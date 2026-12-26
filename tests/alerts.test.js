"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { CreateDocument, SerializeChildren } = require("./fake-dom.js");

const root = path.join(__dirname, "..");
const overlayScript = fs.readFileSync(path.join(root, "script.js"), "utf8");
const renderingScript = fs.readFileSync(path.join(root, "twitch-message.js"), "utf8");

const payload = '<img src=x onerror="alert(1)">';
const escapedPayload = '&lt;img src=x onerror="alert(1)"&gt;';

function LoadOverlay(search = "") {
	const handlers = new Map();
	const document = CreateDocument();
	const alertBox = document.createElement("div");
	const alertBoxContent = document.createElement("div");
	const elements = {
		"#alertBox": alertBox,
		"#alertBoxContent": alertBoxContent,
		"#background": document.createElement("div"),
		"#messageList": document.createElement("ul"),
	};

	document.body = { style: {} };
	document.documentElement = { style: { setProperty() {} } };
	document.querySelector = (selector) => elements[selector];

	const context = {
		console: { debug() {}, log() {}, error() {} },
		document,
		setTimeout: (callback) => callback(),
		StreamerbotClient: class {
			on(event, handler) {
				handlers.set(event, handler);
			}
		},
		URLSearchParams,
		window: { location: { search } },
	};
	context.globalThis = context;
	vm.createContext(context);
	vm.runInContext(renderingScript, context);
	vm.runInContext(overlayScript, context);

	const emit = (event, data) => handlers.get(event)({ data });
	return { context, alertBoxContent, emit };
}

test("overlay scripts never render through innerHTML", () => {
	assert.doesNotMatch(overlayScript, /innerHTML/);
	assert.doesNotMatch(renderingScript, /innerHTML/);
});

const donationAlerts = [
	["StreamlabsDonation", { from: payload, formattedAmount: "5.00", currency: "$" }, `🪙 ${escapedPayload} donated $5.00`],
	["StreamElementsTip", { username: payload, amount: 5, currency: "" }, `🪙 ${escapedPayload} donated $5`],
	["TipeeeStreamDonation", { username: payload, amount: 5, currency: "USD" }, `<img src="icons/platforms/tipeeeStream.png" class="platform"> ${escapedPayload} donated $5`],
	["KofiDonation", { from: payload, amount: 5, currency: "USD" }, `<img src="icons/platforms/kofi.png" class="platform"> ${escapedPayload} donated $5`],
	["KofiShopOrder", { from: payload, amount: 0, currency: "USD", items: [{}] }, `<img src="icons/platforms/kofi.png" class="platform"> ${escapedPayload} ordered 1 item(s) on Ko-fi `],
	["PatreonPledgeCreated", { attributes: { full_name: payload, will_pay_amount_cents: 500 } }, `<img src="icons/platforms/patreon.png" class="platform"> ${escapedPayload} joined Patreon ($5.00)`],
	["FourthwallDonation", { username: payload, amount: 5, currency: "USD" }, `${escapedPayload} donated $5`],
	["YouTubeSuperChat", { user: { name: payload }, amount: "$5.00" }, `🪙 ${escapedPayload} sent a Super Chat ($5.00)`],
];

for (const [handler, data, expected] of donationAlerts) {
	test(`${handler} renders supporter-controlled names as text`, () => {
		const { context, alertBoxContent } = LoadOverlay();

		context[handler](data);

		assert.equal(SerializeChildren(alertBoxContent), expected);
	});
}

const registeredAlerts = [
	["YouTube.GiftMembershipReceived", "showYouTubeMemberships",
		{ gifter: { name: payload }, user: { name: "viewer" }, tier: "Gold" },
		`🎁 ${escapedPayload} gifted a membership to viewer (Gold)!`],
	["Fourthwall.GiftDrawStarted", "showFourthwallAlerts",
		{ offer: { name: payload }, durationSeconds: 30 },
		`🎁 ${escapedPayload} Giveaway! • Type !join in the next 30 seconds for your chance to win!`],
	["Fourthwall.SubscriptionPurchased", "showFourthwallAlerts",
		{ nickname: payload, currency: "EUR", amount: 5 },
		`${escapedPayload} subscribed EUR 5`],
];

for (const [event, setting, data, expected] of registeredAlerts) {
	test(`${event} renders the event data as text`, () => {
		const { emit, alertBoxContent } = LoadOverlay();

		emit(event, data);

		assert.equal(SerializeChildren(alertBoxContent), expected);
	});

	test(`${event} stays hidden when ${setting} is disabled`, () => {
		const { emit, alertBoxContent } = LoadOverlay(`?${setting}=false`);

		emit(event, data);

		assert.equal(SerializeChildren(alertBoxContent), "");
	});
}

test("Fourthwall.SubscriptionPurchased keeps the dollar sign for USD", () => {
	const { emit, alertBoxContent } = LoadOverlay();

	emit("Fourthwall.SubscriptionPurchased", { nickname: payload, currency: "USD", amount: 5 });

	assert.equal(SerializeChildren(alertBoxContent), `${escapedPayload} subscribed $5`);
});

function RenderYouTubeMessage(search) {
	const { context, emit } = LoadOverlay(`?showAvatar=false&${search}`);
	const { document } = context;
	const fields = {
		"#username": document.createElement("span"),
		"#platform": document.createElement("span"),
		"#message": document.createElement("span"),
	};
	const instance = { querySelector: (selector) => fields[selector] };
	const messageTemplate = { content: { cloneNode: () => instance } };
	const messageList = { children: [] };
	document.getElementById = (id) => ({ messageTemplate, messageList })[id];
	context.AddMessageItem = (item) => messageList.children.push(item);
	vm.runInContext("Math.random = () => 0.5", context);

	emit("YouTube.Message", {
		eventId: "event",
		user: { id: "user", name: "viewer" },
		message: "Hello <3 :)",
		emotes: [{ name: ":)", imageUrl: "smile.png" }],
	});

	return messageList.children[0];
}

for (const [search, expected] of [
	["showMessage=false&furryMode=true", ""],
	["showMessage=false&furryMode=false", ""],
	["showMessage=true&furryMode=true", 'hewwo &lt;3 <img src="smile.png" class="emote">'],
	["showMessage=true&furryMode=false", 'Hello &lt;3 <img src="smile.png" class="emote">'],
]) {
	test(`YouTube.Message keeps the username and respects ${search}`, () => {
		const item = RenderYouTubeMessage(search);

		assert.equal(item.querySelector("#username").innerText, "viewer");
		assert.equal(SerializeChildren(item.querySelector("#message")), expected);
	});
}

test("YouTube.Message stays hidden when showYouTubeMessages is disabled", () => {
	assert.equal(RenderYouTubeMessage("showYouTubeMessages=false&furryMode=true"), undefined);
});

test("channel point redemptions render the reward title as text beside the icon", () => {
	const { context, alertBoxContent } = LoadOverlay();

	context.TwitchRewardRedemption({ user_name: "viewer", reward: { title: payload, cost: 100 } });

	assert.equal(
		SerializeChildren(alertBoxContent),
		`viewer redeemed ${escapedPayload} <img src="icons/badges/twitch-channel-point.png" class="platform"> 100`,
	);
});

test("announcements render message parts as text and emotes", () => {
	const { context, alertBoxContent } = LoadOverlay();

	context.TwitchAnnouncement({
		announcementColor: "BLUE",
		text: `${payload} Kappa`,
		parts: [
			{ type: "text", text: `${payload} ` },
			{ type: "emote", text: "Kappa", imageUrl: "https://example.com/kappa.png" },
		],
	});

	assert.equal(
		SerializeChildren(alertBoxContent),
		`<span>${escapedPayload} <img src="https://example.com/kappa.png" class="emote"></span>`,
	);
});

test("announcements without message parts render the raw text", () => {
	const { context, alertBoxContent } = LoadOverlay();

	context.TwitchAnnouncement({ announcementColor: "GREEN", text: payload });

	assert.equal(SerializeChildren(alertBoxContent), `<span>${escapedPayload}</span>`);
});
