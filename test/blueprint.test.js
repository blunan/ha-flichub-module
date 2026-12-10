// Validates that flic-button.yaml matches the flic_click event type and click branches.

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
