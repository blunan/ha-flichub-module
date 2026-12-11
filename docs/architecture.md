---
description: How the Flic Hub module works inside, from QuickJS button events and click filtering to its Home Assistant REST API requests.
---

# How it works

The module is CommonJS JavaScript running in the Flic Hub's QuickJS environment (supporting most of ES2023). It listens for button events via `buttons` and communicates with the Home Assistant REST API via `http`, as documented in the [Flic Hub SDK](https://hubsdk.flic.io/static/documentation/).

## Code map

```text
flic_hub_module/
|-- main.js        Entry point: initial sync, periodic sync, and the button event handlers
|-- ha.js          Home Assistant REST requests and response logging
|-- utils.js       Entity names, display names, icons, and the per-button click state
|-- logger.js      Log-level filtering and console formatting
|-- constants.js   Click types, states, log levels, and the initial click state
|-- config.js      User settings, edited in the Flic Hub IDE
`-- module.json    Module metadata: name, version, author, and license
```

Each file requires these modules; `buttons` and `http` come from the hub:

```text
main.js    -> ha.js, utils.js, logger.js, config.js, constants.js, buttons
ha.js      -> utils.js, logger.js, config.js, constants.js, http
utils.js   -> config.js, constants.js
logger.js  -> config.js, constants.js
config.js  -> constants.js
```

## Lifecycle overview { #lifecycle }

`main.js` does its work as soon as the hub loads it:

1. **Initial sync:** for every button from `getButtons()`, it resets the button's click state and sends the button state (`off`), battery, and connectivity.
2. **Periodic sync:** `setInterval` sends the button state (`on` while `pressedTimestamp` is not `0`, otherwise `off`), battery, and connectivity of every button again every `SYNC_TIME` milliseconds.
3. **Event handlers:** it registers a handler for each button event below.

## Button events { #button-events }

SDK events include only `bdaddr` and click flags; handlers look up the full button object using `getButton(bdaddr)`. `buttonDeleted` requires only `bdaddr`.

`getButton` returns `null` when the hub no longer knows the button, for example when it was removed before a queued event reached its handler. Every handler that calls it logs a warning and returns early: it sends nothing to Home Assistant and leaves the button's click state alone.

| SDK event | Click state | Sent to Home Assistant |
|---|---|---|
| `buttonConnected` | Reset | Button state `off`, battery, connectivity |
| `buttonReady` | — | Connectivity |
| `buttonDisconnected` | `pressedTimestamp` cleared if the button was pressed; the rest is unchanged | Connectivity, and button state `off` if the button was pressed |
| `buttonDown` | `pressedTimestamp` = now | Button state `on` |
| `buttonUp` | Armed, or the hold window restarts, then `pressedTimestamp` cleared ([see below](#button-up)) | Button state `off` |
| `buttonSingleOrDoubleClickOrHold` | Updated when the click is accepted, or when rule 3 ignores a single or double ([see below](#click-decision)) | A `flic_click` event, if accepted; for a hold with no recorded press, button state `on` first |
| `buttonDeleted` | Deleted | Deletes the three entities |

## Click filtering { #click-filtering }

### Per-button state

`utils.js` keeps a `Map` from `bdaddr` to each button's click state, so buttons never share state. Each entry starts as a copy of the frozen `C.INITIAL_STATE`:

| Field | Initial | Meaning |
|---|---|---|
| `pressedTimestamp` | `0` | When the current press started; `0` when the button isn't pressed: after a reset or once released |
| `eventTimestamp` | `0` | When the last click was accepted, or when the hold window last restarted |
| `eventEmitted` | `'none'` | `'none'` after a reset, `'waiting'` once armed by a press and release, or the type of the last click that used up the press: an accepted click, or a single or double ignored by rule 3 |

Getters for an unknown button return `C.INITIAL_STATE` without creating an entry; setters create it. `getButtonState` returns a copy.

### On `buttonUp` { #button-up }

```text
if pressedTimestamp is not 0:                  # a press was recorded; otherwise the release is ignored here
    if eventEmitted is 'hold' and pressedTimestamp - eventTimestamp < MIN_EVENTS_OFFSET:
        # the release that ends a hold, or a quick re-press that belongs to it
        if pressedTimestamp > eventTimestamp: log a warning (a new press inside the hold window)
        eventTimestamp = now                   # the hold window restarts at this release
    else:
        eventEmitted = 'waiting'               # armed: the next single or double may pass
    pressedTimestamp = 0                       # the button is no longer pressed
send button state off                          # always, whatever the click state
```

A release without a recorded press arms nothing and leaves the hold window alone. It happens after a reconnect during a press, which resets the state, unless a hold was accepted in the meantime. It keeps an unmatched release from arming a click from an earlier press.

### On a click event { #click-decision }

```text
type = single, double, or hold
1. eventEmitted is 'none' and type is not hold        -> ignore: no press since the reset
2. eventEmitted is not 'waiting' and type is not hold -> ignore: no new press since the last event
3. now - eventTimestamp < MIN_EVENTS_OFFSET           -> ignore: too soon; if type is not hold,
                                                         eventEmitted = type (the press is used up,
                                                         eventTimestamp is unchanged)
4. otherwise                                          -> accept: eventTimestamp = now,
                                                         eventEmitted = type;
                                                         if type is hold and pressedTimestamp is 0,
                                                         pressedTimestamp = now, send button state on;
                                                         send flic_click
```

An accepted hold proves the button is down, so it records the press when none is recorded, which happens after a reconnect during the press, and sends the button state `on` before the `flic_click` event. The reconnect had sent `off` and no `buttonDown` follows, so without it Home Assistant would show `off` for the whole hold and an automation that repeats while the sensor is `on` would stop at once. The state goes first so an automation the event starts has the best chance to see `on`. The release then takes the hold branch of [`buttonUp`](#button-up) and restarts the hold window, and a sync in between reports the button as `on`. The stamp equals `eventTimestamp`, which is why the `buttonUp` warning checks `>`: a hold's own release never counts as a new press.

The comparisons are strict, so a click that arrives exactly `MIN_EVENTS_OFFSET` after the previous one is accepted. A single or double ignored by rule 3 leaves `eventTimestamp` alone, so the window stays anchored to the last accepted click, and records its type so rule 2 ignores any further single or double until a new press arms `'waiting'`. A hold ignored by rule 3 changes nothing. Traced through the rules:

```text
single           down -> up (armed) -> single (accepted)
double           down -> up (armed) -> down -> up -> double (accepted) -> single (rule 2: ignored)
hold             down -> hold (accepted) -> up (hold window restarts) -> single (rule 2: ignored)
re-press         ... hold -> up -> down within MIN_EVENTS_OFFSET -> up (stays in the hold, not armed)
too soon         ... single (accepted) -> down -> up -> down -> up -> double (rule 3: ignored, press used up) -> single (rule 2: ignored)
after reconnect  connected (reset) -> single (rule 1: ignored)
```

## Home Assistant requests { #home-assistant-requests }

All requests route through `notifyHomeAssistant()` in `ha.js`, which attaches bearer token and JSON headers. When `USE_CUSTOM_CERTIFICATE` is enabled, it configures `customTrustStore` with `CUSTOM_CERTIFICATES` and `VERIFY_CERTIFICATE`.

`<address>` below is the button's `bdaddr` without colons:

| Function | Request | Body |
|---|---|---|
| `sendButtonState` | `POST /api/states/binary_sensor.flic_<address>` | `state`: `on` or `off`; `attributes`: `friendly_name` |
| `sendButtonBatteryState` | `POST /api/states/sensor.flic_<address>_battery` | `state`: the level, or `unknown`; `attributes`: `device_class: battery`, `unit_of_measurement: %`, `state_class: measurement`, `icon`, `friendly_name` |
| `sendButtonConnectivityState` | `POST /api/states/binary_sensor.flic_<address>_connectivity` | `state`: `on` or `off`, from the button's `ready` flag; `attributes`: `device_class: connectivity`, `icon`, `friendly_name` |
| `sendButtonEvent` | `POST /api/events/flic_click` | `button_name`, `button_address`, `click_type` |
| `sendRemovedState` | `DELETE` each of the three state paths | — |

These entity IDs, event names, payload keys, and values are a compatibility contract with users' automations, the [blueprint](examples.md#blueprint), and the flicd add-on. Change them only on purpose, together with the README, these docs, the blueprint, and the contract tests.

The response callback picks the log level:

| Outcome | Logged at |
|---|---|
| `makeRequest` reports an error: the request couldn't be completed | `error`: the request and the error |
| HTTP status outside `200` to `299` (redirects included) or missing from the response, except `404` for a `DELETE` | `error`: the request and the response |
| Anything else | `debug`: the request and the response |

Logged requests reconstruct only the method, URL, and body, ensuring bearer tokens in headers are never logged.

## Architectural principles { #principles }

- **Hub runtime only:** QuickJS language features, CommonJS `require` and `exports`, and only the globals the hub provides (`console` and the timer functions). ESLint rejects Node.js globals in `flic_hub_module/`.
- **No comments in the module:** users paste these files into the IDE, and many aren't programmers. Explanations live in these docs.
- **SDK interfaces stay in place:** production code calls `buttons` and `http` directly, and the tests [mock those modules](testing.md#mocking) instead of swapping in Node.js abstractions.
- **One event per press:** a click is accepted at most once per physical press, and the press sensor always mirrors the physical button.
- **Never log credentials.**
