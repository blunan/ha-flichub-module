// Validates that flic-button.yaml matches the flic_click event type, click branches and run mode.

const fs = require("fs");
const path = require("path");

const blueprint = fs.readFileSync(path.join(__dirname, "..", "flic-button.yaml"), "utf8");

test("triggers on the flic_click event, filtered by button_name", () => {
	expect(blueprint).toMatch(/^\s+event_type: flic_click$/m);
	expect(blueprint).toMatch(/^\s+button_name: !input button_name$/m);
});

test("has exactly one branch per click type the module sends", () => {
	const branches = [...blueprint.matchAll(/trigger\.event\.data\.click_type == '([^']*)'/g)].map((match) => match[1]);
	expect(branches).toEqual(["single", "double", "hold"]);
});

// A click during a running action is dropped; silent keeps it out of the Home Assistant log.
test("runs one action at a time and drops overlapping clicks silently", () => {
	expect(blueprint).toMatch(/^mode: single$/m);
	expect(blueprint).toMatch(/^max_exceeded: silent$/m);
});
