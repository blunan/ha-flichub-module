// main.test.js loads main.js once with MAX_QUEUED_TIME set. These cases load it
// again, each in a fresh module registry, to cover a config.js that predates the
// option (the key is missing), an explicit null, a number, and other values,
// which are ignored with a warning. The mock button manager is
// required inside the registry so it is the instance main.js sees.

// Distinct from the shipped option's default, so a value applied from config can't be mistaken for it.
const HUB_DEFAULT_MAX_AGE = 42;

function loadMain(configOverrides, deleteKeys = []) {
	let buttonManager;
	let logger;
	jest.isolateModules(() => {
		jest.doMock("../flic_hub_module/ha.js");
		jest.doMock("../flic_hub_module/config", () => {
			const config = {
				...jest.requireActual("../flic_hub_module/config"),
				SYNC_TIME: 60_000,
				LOG_LEVEL: jest.requireActual("../flic_hub_module/constants").LOG_LEVEL_NONE,
				...configOverrides,
			};
			deleteKeys.forEach((key) => delete config[key]);
			return config;
		});
		buttonManager = require("./mocks/buttons");
		buttonManager.__setButtons([]);
		// Stands in for the hub's own limit, so "untouched" is observable.
		buttonManager.maxAge = HUB_DEFAULT_MAX_AGE;
		logger = require("../flic_hub_module/logger");
		jest.spyOn(logger, "warn");
		require("../flic_hub_module/main.js");
	});
	return { buttonManager, logger };
}

beforeEach(() => {
	jest.useFakeTimers();
});

afterEach(() => {
	jest.useRealTimers();
	jest.resetModules();
	jest.dontMock("../flic_hub_module/ha.js");
	jest.dontMock("../flic_hub_module/config");
});

describe("MAX_QUEUED_TIME at startup", () => {
	test("a config.js without the option leaves the hub's maxAge untouched and logs no warning", () => {
		const { buttonManager, logger } = loadMain({}, ["MAX_QUEUED_TIME"]);

		expect(buttonManager.maxAge).toBe(HUB_DEFAULT_MAX_AGE);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	// Assigning undefined would turn the hub's age limit off.
	test("an option set to undefined leaves the hub's maxAge untouched and logs no warning", () => {
		const { buttonManager, logger } = loadMain({ MAX_QUEUED_TIME: undefined });

		expect(buttonManager.maxAge).toBe(HUB_DEFAULT_MAX_AGE);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	test("null passes through, so the hub delivers presses however late", () => {
		const { buttonManager, logger } = loadMain({ MAX_QUEUED_TIME: null });

		expect(buttonManager.maxAge).toBeNull();
		expect(logger.warn).not.toHaveBeenCalled();
	});

	test("a number is applied as is", () => {
		const { buttonManager, logger } = loadMain({ MAX_QUEUED_TIME: 3 });

		expect(buttonManager.maxAge).toBe(3);
		expect(logger.warn).not.toHaveBeenCalled();
	});

	// The hub reads any non-number as no limit, so a quoted number or false must not reach it.
	test.each([
		["a quoted number", "15"],
		["false", false],
	])("%s is ignored with a warning and leaves the hub's maxAge untouched", (label, value) => {
		const { buttonManager, logger } = loadMain({ MAX_QUEUED_TIME: value });

		expect(buttonManager.maxAge).toBe(HUB_DEFAULT_MAX_AGE);
		expect(logger.warn).toHaveBeenCalledTimes(1);
	});
});
