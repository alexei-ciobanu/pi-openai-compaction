import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import path from "node:path";

describe("pi smoke", () => {
	test(
		"loads from the local package path",
		() => {
			const packageDir = path.resolve(import.meta.dir, "..");
			const result = spawnSync(
				"pi",
				[
					"--no-session",
					"--offline",
					"--no-extensions",
					"--no-skills",
					"--no-prompt-templates",
					"-e",
					packageDir,
					"--list-models",
				],
				{ encoding: "utf8" },
			);

			expect(result.status).toBe(0);
			expect(result.stderr.trim()).toBe("");
			expect(result.stdout).toContain("provider");
		},
		30000,
	);
});
