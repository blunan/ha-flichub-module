---
description: Test the Flic Hub module in Node.js with Jest by mocking the hub SDK's QuickJS runtime, and follow the conventions for writing new tests.
---

# Testing

The deployable module source in `flic_hub_module/` targets the [Flic Hub SDK](https://hubsdk.flic.io/static/documentation/) QuickJS runtime, not Node.js. Hub APIs like `require("buttons")` and `http.makeRequest` do not exist in Node.js.

To test this module on development workstations and in CI:

- The Flic Hub `buttons` module is mapped to [`test/mocks/buttons.js`](https://github.com/blunan/ha-flichub-module/blob/main/test/mocks/buttons.js) via Jest's `moduleNameMapper`.
- The Flic Hub `http` client is mocked virtually (`jest.mock("http", ..., { virtual: true })`).
- All module files under `flic_hub_module/` execute directly without modifications or Node.js runtime abstractions.

## Running the suite { #running }

### In the dev container (recommended)

Open the repository in the dev container (VS Code: **Reopen in Container**). The container environment provides Node.js 26 and installs all dependencies automatically.

From the repository root:

```sh
# Run the Jest test suite
npm test

# Run tests with coverage (enforces 100% thresholds)
npm run test:coverage

# Run ESLint (enforces QuickJS global restrictions and style)
npm run lint
```

### Running targeted tests

You can pass arguments to Jest through `npm test` or `npx jest`:

```sh
# Run a single test file
npm test -- test/main.test.js

# Run tests matching a specific test name pattern
npm test -- -t "Home Assistant contract"

# Run tests in watch mode during development
npx jest --watch
```

### In a throwaway container { #throwaway }

If the dev container is unavailable, run the checks in its image with Docker. The checkout is mounted read-only and copied inside, so `node_modules/` and coverage output never reach your machine:

```sh
docker run --rm -v "$PWD:/src:ro" -w /work mcr.microsoft.com/devcontainers/javascript-node:26-trixie sh -c '
  tar -C /src --exclude=node_modules --exclude=.git -cf - . | tar -xf - &&
  npm ci && npm run lint && npm run test:coverage'
```

For a targeted run, replace `npm run lint && npm run test:coverage` with the test command, such as `npm test -- test/main.test.js`.

### Locally { #locally }

Without Docker, install Node.js 26, then run `npm ci` and the commands above from the repository root.

CI ([`.github/workflows/test.yml`](https://github.com/blunan/ha-flichub-module/blob/main/.github/workflows/test.yml)) runs `npm run lint` and `npm run test:coverage` on every push and pull request.

## Test suite layout { #layout }

| Test file | Target source | Key coverage & responsibilities |
| :--- | :--- | :--- |
| [`main.test.js`](https://github.com/blunan/ha-flichub-module/blob/main/test/main.test.js) | `flic_hub_module/main.js` | Button lifecycle handlers (`load`, `connected`, `ready`, `disconnected`, `deleted`), events for buttons the hub no longer knows, periodic background sync (`SYNC_TIME`), gesture arming and state transitions, phantom/duplicate click suppression, and Home Assistant contract assertions. |
| [`main.max-age.test.js`](https://github.com/blunan/ha-flichub-module/blob/main/test/main.max-age.test.js) | `flic_hub_module/main.js` | Startup handling of `MAX_QUEUED_TIME`: missing from an older `config.js`, `null`, a number, and other values, which are ignored with a warning. Each case loads `main.js` in its own `jest.isolateModules` registry, because `main.test.js` loads it once. |
| [`ha.test.js`](https://github.com/blunan/ha-flichub-module/blob/main/test/ha.test.js) | `flic_hub_module/ha.js` | REST API request structures (`POST`, `DELETE`), URL path formatting, payload attributes, authentication headers (`Bearer` token), custom TLS certificates/hostname verification, and HTTP response logging & token redaction. |
| [`utils.test.js`](https://github.com/blunan/ha-flichub-module/blob/main/test/utils.test.js) | `flic_hub_module/utils.js` | Button entity naming (`flic_<bdaddr>`), friendly names with suffixes, battery icon calculation with configurable threshold (`WARNING_BATTERY_LEVEL`), connectivity icons, and per-button event state isolation. |
| [`logger.test.js`](https://github.com/blunan/ha-flichub-module/blob/main/test/logger.test.js) | `flic_hub_module/logger.js` | Log-level filtering (`NONE`, `ERROR`, `WARNING`, `INFO`, `DEBUG`) and console message formatting (`<timestamp> : <prefix> : <message>`). Spies on `console.log`. |
| [`blueprint.test.js`](https://github.com/blunan/ha-flichub-module/blob/main/test/blueprint.test.js) | `flic-button.yaml` | Validates that the Home Assistant automation blueprint triggers on `flic_click` and contains branch conditions for all supported click types (`single`, `double`, `hold`), and that it runs in `single` mode with `max_exceeded: silent`. |
| [`mocks/buttons.js`](https://github.com/blunan/ha-flichub-module/blob/main/test/mocks/buttons.js) | Flic Hub SDK `buttons` | Mock button manager. Records event handlers, provides safe shallow copies of button objects (matching SDK behavior), and exposes test helpers (`__setButtons`, `__addButton`, `__fire`). |

## Mocking and runtime simulation { #mocking }

### 1. Flic Hub `buttons` module

Jest maps `require("buttons")` directly to `test/mocks/buttons.js` via `package.json`'s `jest.moduleNameMapper`.

- **Button isolation:** `getButtons()` and `getButton(bdaddr)` return shallow copies (`{ ...button }`), ensuring that changes inside the module under test do not corrupt test fixtures.
- **Unknown buttons:** `getButton(bdaddr)` returns `null` for an address that isn't in the list, as the SDK does. Fire an event for such an address to test a button the hub no longer knows.
- **`maxAge`:** `main.js` writes the `MAX_QUEUED_TIME` option to the mock's `maxAge` property when it loads, as it does on the hub's `buttons` module. Assert on that property to test the startup handling.
- **`__setButtons(list)`:** Replaces the list of buttons known to the mock button manager.
- **`__addButton(button)`:** Adds a button to the existing list.
- **`__fire(event, eventObj)`:** Invokes the registered handler for `buttonDown`, `buttonUp`, `buttonSingleOrDoubleClickOrHold`, `buttonConnected`, `buttonReady`, `buttonDisconnected`, or `buttonDeleted`. Throws if no handler was registered.

### 2. Virtual `http` module

Because `flic_hub_module/ha.js` requires the host SDK's `http` module, `test/ha.test.js` declares a virtual mock:

```js
jest.mock("http", () => ({ makeRequest: jest.fn() }), { virtual: true });
```

- Inspect outgoing requests via `http.makeRequest.mock.calls[i][0]`.
- Simulate responses by triggering the callback: `http.makeRequest.mock.calls[i][1](error, result)`.

## Conventions for writing tests { #conventions }

### 1. Never assert against raw `config.js` values

`flic_hub_module/config.js` is a user-edited deployment file. Never assume its default values in a test.

- Pin configuration values at module scope:

    ```js
    jest.mock("../flic_hub_module/config", () => ({
    	...jest.requireActual("../flic_hub_module/config"),
    	MIN_EVENTS_OFFSET: 600,
    	SYNC_TIME: 60_000,
    	LOG_LEVEL: jest.requireActual("../flic_hub_module/constants").LOG_LEVEL_NONE,
    }));
    ```

- Override specific properties per test using `jest.replaceProperty`:

    ```js
    jest.replaceProperty(CFG, "WARNING_BATTERY_LEVEL", 15);
    ```

- Restore mocks in `afterEach()` with `jest.restoreAllMocks()`.

### 2. Use literal values for Home Assistant contract tests

Comparing expectations against `constants.js` hides an accidental contract change when a constant's value changes. Use string and object literals for every value Home Assistant consumes:

- **Click types:** `"single"`, `"double"`, `"hold"`
- **Binary sensor states:** `"on"`, `"off"`
- **Battery state and icon:** `"unknown"`, `"mdi:battery-unknown"`, `50`, `"mdi:battery-50"`
- **Event types and payloads:** `event_type: "flic_click"`, payload keys `button_name`, `button_address`, `click_type`
- **Entity IDs:** `binary_sensor.flic_<address>`, `sensor.flic_<address>_battery`, `binary_sensor.flic_<address>_connectivity`
- **HTTP endpoints and methods:** `POST`, `DELETE`, `/api/states/...`, `/api/events/flic_click`

### 3. Isolate per-button state with unique `bdaddr`

`flic_hub_module/utils.js` maintains module-level state keyed by the button's Bluetooth address (`bdaddr`).

- Give every test case a unique `bdaddr` (e.g., `"aa:aa:aa:00:00:01"`, `"aa:aa:aa:00:00:02"`) so event state (`pressedTimestamp`, `eventTimestamp`, `eventEmitted`) cannot leak between tests.
- Build button objects with a helper such as `mkButton(bdaddr, extra)`.

### 4. Manage `main.js` require-time side effects

Requiring `flic_hub_module/main.js` immediately executes `initButtons()`, starts a background `setInterval` for periodic synchronization, and registers event listeners with `buttonManager.on()`.

- Set up fake timers (`jest.useFakeTimers()`), mock `ha.js`, mock/pin `config.js`, and seed initial buttons with `buttonManager.__setButtons()` *before* requiring `main.js`.
- Require `main.js` **only once** per test file inside `beforeAll()`.
- Capture require-time calls (like `initButtons` HA requests) in `beforeAll()` before `beforeEach()` clears mocks.

### 5. Simulate SDK gestures in the documented order { #gesture-order }

The Flic Hub SDK fires gestures with specific event ordering and payloads (see [What the hub reports](behavior.md#what-the-hub-reports) for the timing):

- **Single or double click:**
    1. `buttonDown` (`{ bdaddr }`)
    2. `buttonUp` (`{ bdaddr }`) — this release arms the click cycle (setting `eventEmitted` to `"waiting"`).
    3. `buttonSingleOrDoubleClickOrHold` (`{ bdaddr, isSingleClick: true }` or `{ bdaddr, isDoubleClick: true }`).
- **Hold:**
    1. `buttonDown` (`{ bdaddr }`)
    2. `buttonSingleOrDoubleClickOrHold` (`{ bdaddr, isHold: true }`) — fires while the button is still pressed.
    3. `buttonUp` (`{ bdaddr }`) — release re-anchors the timestamp to filter trailing spurious single clicks.

!!! note "SDK events are not button objects"
    SDK event objects are **not** complete button objects. They contain `{ bdaddr }` and boolean click flags (`isSingleClick`, `isDoubleClick`, `isHold`). The module looks up the full button with `getButton(bdaddr)`.

### 6. Control fake timers and reset the clock

- Call `jest.setSystemTime(BASE_TIME)` in `beforeEach()` to avoid tests inheriting mutated clock times from previous tests.
- Use `jest.setSystemTime(Date.now() + ms)` when advancing time for gesture and offset tests (`MIN_EVENTS_OFFSET`).
- Use `jest.advanceTimersByTime()` only to test the interval itself: it also runs recurring intervals such as `SYNC_TIME`.

### 7. Assert observable behavior, never volatile log text

- Do not assert on exact log message text; log wording is internal and volatile.
- Never spy on `console.log` outside `test/logger.test.js`.
- For `flic_hub_module/ha.js`, spy on `logger` methods (`logger.error`, `logger.debug`) to verify which log severity is chosen for different HTTP response codes.
- **Security check:** verify that credentials (`SERVER_AUTH_TOKEN`) never appear in logged messages or error callbacks.

### 8. Make sure tests can fail

- An unknown button reads as `INITIAL_STATE`. To test that an operation resets or deletes button state, seed non-default state first (`utils.setButtonPressedTimestamp`, `utils.setButtonEventEmitted`, and so on), then verify the reset.
- When you add a test, temporarily invert the condition in production code and confirm the test fails before you trust a green result.

### 9. Keep 100% coverage and a clean lint

`package.json` enforces a 100% threshold for every file under `flic_hub_module/`:

```json
"coverageThreshold": {
	"global": {
		"lines": 100,
		"branches": 100,
		"functions": 100,
		"statements": 100
	}
}
```

- A change that drops coverage below 100% fails CI. Don't lower or disable the thresholds.
- ESLint rejects Node.js globals (`process`, `Buffer`, `__dirname`, `fs`, and so on) and browser globals in `flic_hub_module/`, which keeps it compatible with the Flic Hub QuickJS runtime.
