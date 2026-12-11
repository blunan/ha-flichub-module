// main.js executes side effects at require time (initial sync, interval start,
// and event registration). Mocks and fake timers are configured before requiring
// it once in beforeAll. Handlers are captured by the mock and fired via `__fire`.

jest.mock("../flic_hub_module/ha.js");
// Pin config defaults and silence logs to isolate timing tests.
jest.mock("../flic_hub_module/config", () => ({
	...jest.requireActual("../flic_hub_module/config"),
	MIN_EVENTS_OFFSET: 600,
	SYNC_TIME: 60_000,
	LOG_LEVEL: jest.requireActual("../flic_hub_module/constants").LOG_LEVEL_NONE,
}));

const ha = require("../flic_hub_module/ha");
const utils = require("../flic_hub_module/utils");
const CFG = require("../flic_hub_module/config");
const C = require("../flic_hub_module/constants");
const buttonManager = require("./mocks/buttons");

const LOAD_TIME = 1_700_000_000_000;

// The two buttons present at load time.
const buttonA = { bdaddr: "80:e4:da:78:b0:5d", name: "Living Room", batteryStatus: 90, ready: true };
const buttonB = { bdaddr: "80:e4:da:11:22:33", name: null, batteryStatus: null, ready: false };

// Event tests use distinct bdaddrs so the module-level utils state stays isolated.
const mkButton = (bdaddr, extra) => Object.assign({ bdaddr, name: null, batteryStatus: 50, ready: true }, extra);

// Gesture helpers. Single/double report after release; hold fires during press.
// Use setSystemTime to prevent SYNC_TIME interval execution during timing tests.
const PRESS_MS = 100;
const CLICK_REPORT_MS = 300;
const advance = (ms) => jest.setSystemTime(Date.now() + ms);
const fire = (event, b, extra) => buttonManager.__fire(event, Object.assign({ bdaddr: b.bdaddr }, extra));
const down = (b) => fire("buttonDown", b);
const up = (b) => fire("buttonUp", b);
const clickEvent = (b, extra) => fire("buttonSingleOrDoubleClickOrHold", b, extra);
const SINGLE = { isSingleClick: true };
const DOUBLE = { isDoubleClick: true };
const HOLD = { isHold: true };
const single = (b) => { down(b); advance(PRESS_MS); up(b); advance(CLICK_REPORT_MS); clickEvent(b, SINGLE); };
const sentClickTypes = () => ha.sendButtonEvent.mock.calls.map((c) => c[1]);

let loadCalls;

beforeAll(() => {
	jest.useFakeTimers();
	jest.setSystemTime(LOAD_TIME);
	buttonManager.__setButtons([buttonA, buttonB]);
	require("../flic_hub_module/main.js");
	// Snapshot the calls made during initButtons() before beforeEach clears them.
	loadCalls = {
		sendButtonState: ha.sendButtonState.mock.calls.slice(),
		sendButtonBatteryState: ha.sendButtonBatteryState.mock.calls.slice(),
		sendButtonConnectivityState: ha.sendButtonConnectivityState.mock.calls.slice(),
	};
});

afterAll(() => {
	jest.useRealTimers();
});

beforeEach(() => {
	jest.clearAllMocks();
	// Reset the fake clock before each test to prevent order-dependent time leakage.
	jest.setSystemTime(LOAD_TIME);
});

describe("on load", () => {
	test("each button gets state off, battery, and connectivity", () => {
		expect(loadCalls.sendButtonState).toEqual([
			[buttonA, C.BUTTON_STATE_OFF],
			[buttonB, C.BUTTON_STATE_OFF],
		]);
		expect(loadCalls.sendButtonBatteryState).toEqual([[buttonA], [buttonB]]);
		expect(loadCalls.sendButtonConnectivityState).toEqual([[buttonA], [buttonB]]);
	});
});

describe("periodic sync", () => {
	test("every SYNC_TIME tick reports state, battery and connectivity of the current buttons", () => {
		// Dynamically updated button list proves sync re-evaluates buttons on each tick.
		const buttonC = mkButton("aa:aa:aa:00:00:20");
		buttonManager.__setButtons([buttonA, buttonC]);
		// Two ticks: proves the sync recurs (setInterval), not a one-shot.
		jest.advanceTimersByTime(2 * CFG.SYNC_TIME);

		const perTick = [[buttonA], [buttonC]];
		expect(ha.sendButtonBatteryState.mock.calls).toEqual([...perTick, ...perTick]);
		expect(ha.sendButtonConnectivityState.mock.calls).toEqual([...perTick, ...perTick]);
		const stateTick = [[buttonA, "off"], [buttonC, "off"]];
		expect(ha.sendButtonState.mock.calls).toEqual([...stateTick, ...stateTick]);
	});

	test("a button held across a tick is reported 'on', and 'off' once released", () => {
		const buttonC = mkButton("aa:aa:aa:00:00:21");
		buttonManager.__setButtons([buttonA, buttonC]);

		down(buttonC);
		jest.clearAllMocks();
		jest.advanceTimersByTime(CFG.SYNC_TIME);
		expect(ha.sendButtonState.mock.calls).toEqual([[buttonA, "off"], [buttonC, "on"]]);

		up(buttonC);
		jest.clearAllMocks();
		jest.advanceTimersByTime(CFG.SYNC_TIME);
		expect(ha.sendButtonState.mock.calls).toEqual([[buttonA, "off"], [buttonC, "off"]]);
	});

	test("a hold accepted after a reconnect mid-press turns the state on before it sends the event", () => {
		const b = mkButton("aa:aa:aa:00:00:43");
		buttonManager.__addButton(b);

		down(b);
		fire("buttonConnected", b);
		jest.clearAllMocks();
		clickEvent(b, HOLD);

		expect(ha.sendButtonState.mock.calls).toEqual([[b, "on"]]);
		expect(ha.sendButtonEvent.mock.calls).toEqual([[b, "hold"]]);
		expect(ha.sendButtonState.mock.invocationCallOrder[0]).toBeLessThan(ha.sendButtonEvent.mock.invocationCallOrder[0]);
	});

	test("a hold whose press was recorded sends no extra 'on' at hold time", () => {
		const b = mkButton("aa:aa:aa:00:00:44");
		buttonManager.__addButton(b);

		down(b);
		jest.clearAllMocks();
		clickEvent(b, HOLD);

		expect(ha.sendButtonState).not.toHaveBeenCalled();
		expect(ha.sendButtonEvent.mock.calls).toEqual([[b, "hold"]]);
	});

	test("a hold accepted after a reconnect mid-press makes the next tick report 'on' until its release", () => {
		const buttonC = mkButton("aa:aa:aa:00:00:23");
		buttonManager.__setButtons([buttonA, buttonC]);

		down(buttonC);
		fire("buttonConnected", buttonC);
		clickEvent(buttonC, HOLD);
		jest.clearAllMocks();
		jest.advanceTimersByTime(CFG.SYNC_TIME);
		expect(ha.sendButtonState.mock.calls).toEqual([[buttonA, "off"], [buttonC, "on"]]);

		up(buttonC);
		jest.clearAllMocks();
		jest.advanceTimersByTime(CFG.SYNC_TIME);
		expect(ha.sendButtonState.mock.calls).toEqual([[buttonA, "off"], [buttonC, "off"]]);
	});

	test("a button that disconnects while pressed is reported 'off' by the next tick, not 'on' until it reconnects", () => {
		const buttonC = mkButton("aa:aa:aa:00:00:42");
		buttonManager.__setButtons([buttonA, buttonC]);

		down(buttonC);
		fire("buttonDisconnected", buttonC);
		jest.clearAllMocks();
		jest.advanceTimersByTime(CFG.SYNC_TIME);

		expect(ha.sendButtonState.mock.calls).toEqual([[buttonA, "off"], [buttonC, "off"]]);
	});

	test("a (re)connect while pressed makes the next tick report 'off'", () => {
		const buttonC = mkButton("aa:aa:aa:00:00:22");
		buttonManager.__setButtons([buttonA, buttonC]);

		down(buttonC);
		fire("buttonConnected", buttonC);
		jest.clearAllMocks();
		jest.advanceTimersByTime(CFG.SYNC_TIME);

		expect(ha.sendButtonState.mock.calls).toEqual([[buttonA, "off"], [buttonC, "off"]]);
	});
});

describe("button lifecycle events", () => {
	test("buttonConnected re-initializes the button resolved via getButton", () => {
		const b = mkButton("aa:aa:aa:00:00:01");
		buttonManager.__addButton(b);
		// Seed every field so the reset is observable.
		utils.setButtonPressedTimestamp(b, Date.now());
		utils.setButtonEventTimestamp(b, 999);
		utils.setButtonEventEmitted(b, C.CLICK_HOLD);

		fire("buttonConnected", b);

		expect(ha.sendButtonState).toHaveBeenCalledWith(b, C.BUTTON_STATE_OFF);
		expect(ha.sendButtonBatteryState).toHaveBeenCalledWith(b);
		expect(ha.sendButtonConnectivityState).toHaveBeenCalledWith(b);
		expect(utils.getButtonState(b)).toEqual(C.INITIAL_STATE);
	});

	test("buttonDeleted removes the HA entities and the button's state", () => {
		const b = mkButton("aa:aa:aa:00:00:02");
		utils.setButtonEventTimestamp(b, 999); // seed so the removal is observable
		utils.setButtonEventEmitted(b, C.CLICK_HOLD);

		// Matches SDK behavior: event carries only bdaddr, and button is removed from getButton.
		fire("buttonDeleted", b);

		expect(ha.sendRemovedState).toHaveBeenCalledWith({ bdaddr: b.bdaddr });
		expect(utils.getButtonState(b)).toEqual(C.INITIAL_STATE);
	});

	test.each([
		["buttonReady", "aa:aa:aa:00:00:03"],
		["buttonDisconnected", "aa:aa:aa:00:00:04"],
	])("%s reports connectivity for the resolved button", (event, bdaddr) => {
		const b = mkButton(bdaddr);
		buttonManager.__addButton(b);

		fire(event, b);

		expect(ha.sendButtonConnectivityState).toHaveBeenCalledTimes(1);
		expect(ha.sendButtonConnectivityState).toHaveBeenCalledWith(b);
	});

	test("buttonDisconnected turns a pressed button off at once and clears the press, leaving the click state alone", () => {
		const b = mkButton("aa:aa:aa:00:00:40");
		buttonManager.__addButton(b);
		utils.setButtonEventTimestamp(b, 999);
		utils.setButtonEventEmitted(b, C.CLICK_SINGLE);

		down(b);
		jest.clearAllMocks();
		fire("buttonDisconnected", b);

		expect(ha.sendButtonState.mock.calls).toEqual([[b, "off"]]);
		expect(ha.sendButtonConnectivityState).toHaveBeenCalledWith(b);
		expect(utils.getButtonState(b)).toEqual({ pressedTimestamp: 0, eventTimestamp: 999, eventEmitted: "single" });
	});

	test("buttonDisconnected on a button that isn't pressed sends only connectivity", () => {
		const b = mkButton("aa:aa:aa:00:00:41");
		buttonManager.__addButton(b);

		down(b); advance(PRESS_MS); up(b);
		jest.clearAllMocks();
		fire("buttonDisconnected", b);

		expect(ha.sendButtonState).not.toHaveBeenCalled();
		expect(ha.sendButtonConnectivityState.mock.calls).toEqual([[b]]);
	});

	test("buttonDown turns the state on, stamps the press, and leaves the click state untouched", () => {
		const now = 1_700_000_050_000;
		jest.setSystemTime(now);
		const b = mkButton("aa:aa:aa:00:00:05");
		buttonManager.__addButton(b);
		utils.setButtonEventEmitted(b, C.CLICK_SINGLE);

		down(b);

		expect(ha.sendButtonState).toHaveBeenCalledWith(b, C.BUTTON_STATE_ON);
		expect(utils.getButtonState(b).pressedTimestamp).toBe(now);
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_SINGLE);
	});

	test("buttonUp after a press turns the state off and arms the cycle ('waiting')", () => {
		const b = mkButton("aa:aa:aa:00:00:06");
		buttonManager.__addButton(b);
		utils.setButtonEventEmitted(b, C.CLICK_SINGLE);

		down(b);
		advance(PRESS_MS);
		up(b);

		expect(ha.sendButtonState).toHaveBeenLastCalledWith(b, C.BUTTON_STATE_OFF);
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_WAITING);
	});

	// Reconnection resets pressedTimestamp, preventing pre-connection presses from arming clicks.
	test("buttonUp of a press that started before a (re)connect turns the state off but stays 'none'", () => {
		const b = mkButton("aa:aa:aa:00:00:16");
		buttonManager.__addButton(b);

		down(b);
		fire("buttonConnected", b);
		advance(PRESS_MS);
		up(b);

		expect(ha.sendButtonState).toHaveBeenLastCalledWith(b, C.BUTTON_STATE_OFF);
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_NONE);
	});

	// Hold fires while pressed; buttonUp re-anchors the timestamp to filter the trailing release click.
	test("the release of a hold keeps the 'hold' state and re-anchors the timestamp", () => {
		const holdTime = 1_700_000_600_000;
		const b = mkButton("aa:aa:aa:00:00:0d");
		buttonManager.__addButton(b);

		jest.setSystemTime(holdTime - 1_000);
		down(b);
		jest.setSystemTime(holdTime);
		clickEvent(b, HOLD);
		expect(utils.getButtonEventTimestamp(b)).toBe(holdTime);

		const releaseTime = holdTime + 5_000;
		jest.setSystemTime(releaseTime);
		up(b);

		expect(utils.getButtonEventTimestamp(b)).toBe(releaseTime);
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_HOLD);
		expect(ha.sendButtonState).toHaveBeenLastCalledWith(b, C.BUTTON_STATE_OFF);
	});

	test("buttonUp leaves the timestamp alone after a non-hold event", () => {
		const b = mkButton("aa:aa:aa:00:00:0e");
		buttonManager.__addButton(b);

		single(b);
		const clickTime = Date.now();
		expect(utils.getButtonEventTimestamp(b)).toBe(clickTime);

		advance(5_000);
		down(b);
		advance(PRESS_MS);
		up(b);

		expect(utils.getButtonEventTimestamp(b)).toBe(clickTime);
	});

	// A release without a recorded press must not arm a click from an earlier press.
	test("a buttonUp without a new buttonDown turns the state off but does not arm a click", () => {
		const b = mkButton("aa:aa:aa:00:00:38");
		buttonManager.__addButton(b);

		single(b);
		up(b); // orphan release: no buttonDown since the last one
		expect(ha.sendButtonState).toHaveBeenLastCalledWith(b, "off");
		advance(CFG.MIN_EVENTS_OFFSET);
		clickEvent(b, SINGLE);

		expect(sentClickTypes()).toEqual(["single"]);
	});

	test("a buttonUp without a new buttonDown does not restart the hold window", () => {
		const b = mkButton("aa:aa:aa:00:00:39");
		buttonManager.__addButton(b);

		down(b);
		advance(1_000);
		clickEvent(b, HOLD);
		advance(500);
		up(b); // the hold's own release anchors the window
		advance(CFG.MIN_EVENTS_OFFSET / 2);
		up(b); // orphan release: must not move the anchor
		advance(CFG.MIN_EVENTS_OFFSET / 2);
		down(b); advance(PRESS_MS); up(b); // starts a full window after the anchor: a new click
		advance(CLICK_REPORT_MS);
		clickEvent(b, SINGLE);

		expect(sentClickTypes()).toEqual(["hold", "single"]);
	});
});

// The SDK's getButton returns null once the hub has removed the button, which can
// happen before a queued event's handler runs. The button is never added to the mock.
describe("events for a button the hub no longer knows", () => {
	test.each([
		["buttonConnected", "aa:aa:aa:00:00:30", {}],
		["buttonReady", "aa:aa:aa:00:00:31", {}],
		["buttonDisconnected", "aa:aa:aa:00:00:32", {}],
		["buttonDown", "aa:aa:aa:00:00:33", {}],
		["buttonUp", "aa:aa:aa:00:00:34", {}],
		["buttonSingleOrDoubleClickOrHold", "aa:aa:aa:00:00:35", SINGLE],
		["buttonSingleOrDoubleClickOrHold", "aa:aa:aa:00:00:36", HOLD],
	])("%s is ignored without HA calls or state changes (%s)", (event, bdaddr, extra) => {
		const b = mkButton(bdaddr);
		// Seed every field so any state change is observable, including a reset to initial.
		jest.setSystemTime(LOAD_TIME - 5_000);
		utils.setButtonPressedTimestamp(b, Date.now());
		utils.setButtonEventTimestamp(b, LOAD_TIME - 4_000);
		utils.setButtonEventEmitted(b, C.CLICK_WAITING);
		const seeded = utils.getButtonState(b);
		expect(seeded).not.toEqual(C.INITIAL_STATE);
		jest.setSystemTime(LOAD_TIME);

		expect(() => fire(event, b, extra)).not.toThrow();

		for (const fn of Object.values(ha)) {
			expect(fn).not.toHaveBeenCalled();
		}
		expect(utils.getButtonState(b)).toEqual(seeded);
	});
});

describe("buttonSingleOrDoubleClickOrHold", () => {
	test("a single click sends the event, updates the timestamp, and marks it emitted", () => {
		const b = mkButton("aa:aa:aa:00:00:07");
		buttonManager.__addButton(b);

		single(b);

		expect(ha.sendButtonEvent).toHaveBeenCalledTimes(1);
		expect(ha.sendButtonEvent).toHaveBeenCalledWith(b, C.CLICK_SINGLE);
		expect(utils.getButtonEventTimestamp(b)).toBe(Date.now());
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_SINGLE);
	});

	test("a double click is sent as 'double'; its spurious release single is ignored", () => {
		const b = mkButton("aa:aa:aa:00:00:17");
		buttonManager.__addButton(b);

		down(b); advance(PRESS_MS); up(b);
		advance(PRESS_MS);
		down(b); advance(PRESS_MS); up(b);
		advance(CLICK_REPORT_MS);
		clickEvent(b, DOUBLE);
		// Advance past MIN_EVENTS_OFFSET so suppression relies solely on gesture state checks.
		advance(CFG.MIN_EVENTS_OFFSET);
		clickEvent(b, SINGLE);

		expect(sentClickTypes()).toEqual([C.CLICK_DOUBLE]);
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_DOUBLE);
	});

	test("an event within MIN_EVENTS_OFFSET is ignored; exactly MIN_EVENTS_OFFSET later is accepted", () => {
		const t0 = 1_700_000_400_000;
		const b = mkButton("aa:aa:aa:00:00:0b");
		buttonManager.__addButton(b);
		utils.setButtonEventTimestamp(b, t0); // last accepted event was at t0

		// A full press cycle arms 'waiting', so only the time gate applies.
		jest.setSystemTime(t0);
		down(b); advance(PRESS_MS); up(b);
		jest.setSystemTime(t0 + CFG.MIN_EVENTS_OFFSET - 1);
		clickEvent(b, SINGLE);
		expect(ha.sendButtonEvent).not.toHaveBeenCalled();

		// A rejected click uses up its press, so the retry needs a new press cycle.
		// It ends exactly MIN_EVENTS_OFFSET after t0: the gate is `<`, so this passes.
		down(b); advance(1); up(b);
		expect(Date.now()).toBe(t0 + CFG.MIN_EVENTS_OFFSET);
		clickEvent(b, SINGLE);
		expect(sentClickTypes()).toEqual(["single"]);
	});

	// A click rejected by the time gate uses up its press cycle, so a spurious
	// trailing click without a new press cannot be accepted once the window passes.
	test("a click rejected inside MIN_EVENTS_OFFSET uses up its press; a later click without a new press is ignored", () => {
		const b = mkButton("aa:aa:aa:00:00:37");
		buttonManager.__addButton(b);

		single(b);
		advance(50);
		down(b); advance(PRESS_MS); up(b);
		advance(50);
		clickEvent(b, DOUBLE); // inside the window: rejected
		advance(CFG.MIN_EVENTS_OFFSET);
		clickEvent(b, SINGLE); // spurious, no new press
		expect(sentClickTypes()).toEqual(["single"]);

		advance(CFG.MIN_EVENTS_OFFSET);
		single(b); // a fresh press cycle is accepted again
		expect(sentClickTypes()).toEqual(["single", "single"]);
	});

	// Reconnection resets eventTimestamp, allowing immediate presses within the previous window.
	test("the first click after a (re)connect is accepted even within MIN_EVENTS_OFFSET of the last one", () => {
		const b = mkButton("aa:aa:aa:00:00:0c");
		buttonManager.__addButton(b);

		single(b);
		fire("buttonConnected", b);
		single(b);

		expect(sentClickTypes()).toEqual([C.CLICK_SINGLE, C.CLICK_SINGLE]);
	});

	test("a stray click after a (re)connect, before any new press, is ignored", () => {
		const b = mkButton("aa:aa:aa:00:00:18");
		buttonManager.__addButton(b);

		down(b); advance(PRESS_MS); up(b); // armed: 'waiting'
		fire("buttonConnected", b);
		advance(CLICK_REPORT_MS);
		clickEvent(b, SINGLE);

		expect(ha.sendButtonEvent).not.toHaveBeenCalled();
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_NONE);
	});
});

// Issue #9: Holds fire while pressed; SDK may emit a spurious release click,
// and Flic 2 can emit micro-movement bounce events while held.
describe("hold", () => {
	test("a hold is accepted as the first gesture after init; its release single is dropped", () => {
		const b = mkButton("aa:aa:aa:00:00:19");
		buttonManager.__addButton(b);

		fire("buttonConnected", b);
		down(b);
		advance(1_000);
		clickEvent(b, HOLD);
		advance(500);
		up(b);
		advance(CLICK_REPORT_MS);
		clickEvent(b, SINGLE);

		expect(sentClickTypes()).toEqual([C.CLICK_HOLD]);
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_HOLD);
	});

	// Mid-hold reconnect resets state; ensure the release does not arm a trailing spurious single.
	test("a reconnect between a hold and its release still drops the spurious single", () => {
		const b = mkButton("aa:aa:aa:00:00:0f");
		buttonManager.__addButton(b);

		down(b);
		advance(1_000);
		clickEvent(b, HOLD);
		fire("buttonConnected", b); // BLE glitch mid-press re-inits
		advance(500);
		up(b);
		advance(5_000);
		clickEvent(b, SINGLE);

		expect(sentClickTypes()).toEqual([C.CLICK_HOLD]);
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_NONE);
	});

	// The reset zeroes the press, but the hold proves the button is still down, so its release must still restart the hold window.
	test("a hold accepted after a reconnect mid-press still absorbs a micro-movement press after its release", () => {
		const b = mkButton("aa:aa:aa:00:00:3a");
		buttonManager.__addButton(b);

		down(b);
		fire("buttonConnected", b);
		advance(1_000);
		clickEvent(b, HOLD);
		advance(500);
		up(b);
		advance(100); // 600 ms after the hold: outside a window anchored at the hold itself
		down(b); advance(PRESS_MS); up(b);
		advance(CLICK_REPORT_MS);
		clickEvent(b, SINGLE);

		expect(sentClickTypes()).toEqual(["hold"]);
	});

	test("micro-movement presses during a hold are absorbed into it", () => {
		const b = mkButton("aa:aa:aa:00:00:1a");
		buttonManager.__addButton(b);

		down(b);
		advance(1_000);
		clickEvent(b, HOLD);
		advance(500);
		up(b); // the hold's own release

		// Micro-movement presses arrive within MIN_EVENTS_OFFSET of each release, extending across multiple windows.
		const start = Date.now();
		for (let i = 0; i < 6; i++) {
			advance(CFG.MIN_EVENTS_OFFSET / 3);
			down(b);
			advance(5);
			up(b);
			expect(utils.getButtonEventTimestamp(b)).toBe(Date.now());
			expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_HOLD);
			expect(ha.sendButtonState).toHaveBeenLastCalledWith(b, C.BUTTON_STATE_OFF);
			advance(CFG.MIN_EVENTS_OFFSET / 6);
			clickEvent(b, i % 2 ? DOUBLE : SINGLE);
		}
		expect(Date.now() - start).toBeGreaterThan(2 * CFG.MIN_EVENTS_OFFSET);

		expect(sentClickTypes()).toEqual([C.CLICK_HOLD]);
	});

	test("a press starting MIN_EVENTS_OFFSET after the last hold activity is a new click", () => {
		const b = mkButton("aa:aa:aa:00:00:1b");
		buttonManager.__addButton(b);

		down(b);
		advance(1_000);
		clickEvent(b, HOLD);
		advance(500);
		up(b);
		const anchor = Date.now();

		jest.setSystemTime(anchor + CFG.MIN_EVENTS_OFFSET);
		down(b);
		advance(PRESS_MS);
		up(b);
		expect(utils.getButtonEventEmitted(b)).toBe(C.CLICK_WAITING);
		expect(utils.getButtonEventTimestamp(b)).toBe(anchor);
		advance(CLICK_REPORT_MS);
		clickEvent(b, SINGLE);

		expect(sentClickTypes()).toEqual([C.CLICK_HOLD, C.CLICK_SINGLE]);
	});

	// Holds skip the click-state gates, but not the time window.
	test("a hold within MIN_EVENTS_OFFSET of the last accepted event is ignored", () => {
		const b = mkButton("aa:aa:aa:00:00:1d");
		buttonManager.__addButton(b);

		single(b);
		down(b);
		advance(CFG.MIN_EVENTS_OFFSET - 1);
		clickEvent(b, HOLD);

		expect(sentClickTypes()).toEqual([C.CLICK_SINGLE]);
	});

	test("two separate holds are both accepted", () => {
		const b = mkButton("aa:aa:aa:00:00:1c");
		buttonManager.__addButton(b);

		for (let i = 0; i < 2; i++) {
			down(b);
			advance(1_000);
			clickEvent(b, HOLD);
			advance(500);
			up(b);
			advance(2_000);
		}

		expect(sentClickTypes()).toEqual([C.CLICK_HOLD, C.CLICK_HOLD]);
	});
});

// Use literal values for Home Assistant event contracts to prevent silent failures
// if internal constants change.
describe("Home Assistant contract", () => {
	test("gestures reach HA as click types 'single', 'double' and 'hold'", () => {
		const b = mkButton("aa:aa:aa:00:00:1e");
		buttonManager.__addButton(b);

		single(b);
		advance(CFG.MIN_EVENTS_OFFSET);
		down(b); advance(PRESS_MS); up(b);
		advance(PRESS_MS);
		down(b); advance(PRESS_MS); up(b);
		advance(CLICK_REPORT_MS);
		clickEvent(b, DOUBLE);
		advance(CFG.MIN_EVENTS_OFFSET);
		down(b);
		advance(1_000);
		clickEvent(b, HOLD);

		expect(sentClickTypes()).toEqual(["single", "double", "hold"]);
	});

	test("the button's binary_sensor is 'on' while pressed and 'off' once released", () => {
		const b = mkButton("aa:aa:aa:00:00:1f");
		buttonManager.__addButton(b);

		down(b);
		expect(ha.sendButtonState).toHaveBeenLastCalledWith(b, "on");
		advance(PRESS_MS);
		up(b);
		expect(ha.sendButtonState).toHaveBeenLastCalledWith(b, "off");
	});
});
