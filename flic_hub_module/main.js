const ha = require("./ha");
const CFG = require("./config");
const C = require("./constants");
const utils = require("./utils");
const logger = require("./logger");
const buttonManager = require("buttons");

if(typeof CFG.MAX_QUEUED_TIME === "number" || CFG.MAX_QUEUED_TIME === null) {
	buttonManager.maxAge = CFG.MAX_QUEUED_TIME;
} else if(CFG.MAX_QUEUED_TIME !== undefined) {
	logger.warn("MAX_QUEUED_TIME must be a number or null, the value is ignored and the hub keeps its limit");
}
initButtons();
setInterval(syncButtons, CFG.SYNC_TIME);

function initButtons() {
	const buttons = buttonManager.getButtons();
	for(let i = 0; i < buttons.length; i++) {
		initButton(buttons[i]);
	}
}

function initButton(button) {
	utils.initButtonState(button);
	ha.sendButtonState(button, C.BUTTON_STATE_OFF);
	ha.sendButtonBatteryState(button);
	ha.sendButtonConnectivityState(button);
}

function syncButtons() {
	const buttons = buttonManager.getButtons();
	for(let i = 0; i < buttons.length; i++) {
		ha.sendButtonState(buttons[i], utils.isButtonPressed(buttons[i]) ? C.BUTTON_STATE_ON : C.BUTTON_STATE_OFF);
		ha.sendButtonBatteryState(buttons[i]);
		ha.sendButtonConnectivityState(buttons[i]);
	}
}

function getKnownButton(eventName, obj) {
	const button = buttonManager.getButton(obj.bdaddr);
	if(button == null) {
		logger.warn(eventName + " event ignored, the hub no longer knows the button " + obj.bdaddr);
	}
	return button;
}

function deleteButton(button) {
	utils.deleteButtonState(button);
	ha.sendRemovedState(button);
}

buttonManager.on("buttonConnected", function(obj) {
	const button = getKnownButton("buttonConnected", obj);
	if(button == null) {
		return;
	}
	initButton(button);
});

buttonManager.on("buttonDeleted", function(obj) {
	deleteButton(obj);
});

buttonManager.on("buttonReady", function(obj) {
	const button = getKnownButton("buttonReady", obj);
	if(button == null) {
		return;
	}
	logger.info("onButtonReady detected for " + utils.getButtonFriendlyName(button));
	ha.sendButtonConnectivityState(button);
});

buttonManager.on("buttonDisconnected", function(obj) {
	const button = getKnownButton("buttonDisconnected", obj);
	if(button == null) {
		return;
	}
	logger.warn("onButtonDisconnected detected for " + utils.getButtonFriendlyName(button));
	if(utils.isButtonPressed(button)) {
		utils.clearButtonPressedTimestamp(button);
		ha.sendButtonState(button, C.BUTTON_STATE_OFF);
	}
	ha.sendButtonConnectivityState(button);
});

buttonManager.on("buttonDown", function(obj) {
	const button = getKnownButton("buttonDown", obj);
	if(button == null) {
		return;
	}
	logger.info("onButtonDown detected for " + utils.getButtonFriendlyName(button));
	utils.setButtonPressedTimestamp(button, Date.now());
	ha.sendButtonState(button, C.BUTTON_STATE_ON);
});

buttonManager.on("buttonUp", function(obj) {
	const button = getKnownButton("buttonUp", obj);
	if(button == null) {
		return;
	}
	logger.info("onButtonUp detected for " + utils.getButtonFriendlyName(button));
	if(utils.isButtonPressed(button)) {
		const state = utils.getButtonState(button);
		if(state.eventEmitted === C.CLICK_HOLD && state.pressedTimestamp - state.eventTimestamp < CFG.MIN_EVENTS_OFFSET) {
			if(state.pressedTimestamp > state.eventTimestamp) {
				logger.warn("Press on " + utils.getButtonFriendlyName(button) + " started less than MIN_EVENTS_OFFSET(" + CFG.MIN_EVENTS_OFFSET + "ms) after the last '" + C.CLICK_HOLD + "' event, it is treated as part of the same hold and its click events will be ignored");
			}
			utils.setButtonEventTimestamp(button, Date.now());
		} else {
			utils.setButtonEventEmitted(button, C.CLICK_WAITING);
		}
		utils.clearButtonPressedTimestamp(button);
	}
	ha.sendButtonState(button, C.BUTTON_STATE_OFF);
});

buttonManager.on("buttonSingleOrDoubleClickOrHold", function(obj) {
	const timestamp = Date.now();
	const button = getKnownButton("buttonSingleOrDoubleClickOrHold", obj);
	if(button == null) {
		return;
	}
	const lastEventEmitted = utils.getButtonEventEmitted(button);
	const lastEventTimestamp = utils.getButtonEventTimestamp(button);
	const clickType = obj.isSingleClick ? C.CLICK_SINGLE : obj.isDoubleClick ? C.CLICK_DOUBLE : C.CLICK_HOLD;
	if(lastEventEmitted === C.CLICK_NONE && clickType !== C.CLICK_HOLD) {
		logger.warn("Click type '" + clickType + "' event for " + utils.getButtonFriendlyName(button) + " ignored, the button has not been pressed since it was initialized");
	} else if(lastEventEmitted !== C.CLICK_WAITING && clickType !== C.CLICK_HOLD) {
		logger.warn("Click type '" + clickType + "' event for " + utils.getButtonFriendlyName(button) + " ignored, no new press (buttonDown -> buttonUp) since '" + lastEventEmitted + "' at " + lastEventTimestamp);
	} else if(timestamp - lastEventTimestamp < CFG.MIN_EVENTS_OFFSET) {
		const lastEventLabel = lastEventEmitted === C.CLICK_WAITING ? "the last event" : "'" + lastEventEmitted + "'";
		logger.warn("Click type '" + clickType + "' event for " + utils.getButtonFriendlyName(button) + " ignored, emitted less than MIN_EVENTS_OFFSET(" + CFG.MIN_EVENTS_OFFSET + "ms) since " + lastEventLabel + " at " + lastEventTimestamp);
		if(clickType !== C.CLICK_HOLD) {
			utils.setButtonEventEmitted(button, clickType);
		}
	} else {
		logger.info("Click type '" + clickType + "' event for " + utils.getButtonFriendlyName(button) + " emitted at " + timestamp);
		if(clickType === C.CLICK_HOLD && !utils.isButtonPressed(button)) {
			utils.setButtonPressedTimestamp(button, timestamp);
		}
		utils.setButtonEventTimestamp(button, timestamp);
		utils.setButtonEventEmitted(button, clickType);
		ha.sendButtonEvent(button, clickType);
	}
});
