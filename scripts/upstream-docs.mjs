import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const manifestPath = join(root, "docs", "upstream", "manifest.json");
const sources = [
	{
		id: "xai-context-compaction",
		url: "https://docs.x.ai/developers/advanced-api-usage/context-compaction.md",
		path: "docs/upstream/xai-context-compaction.md",
	},
	{
		id: "openai-compaction",
		url: "https://developers.openai.com/api/docs/guides/compaction.md",
		path: "docs/upstream/openai-compaction.md",
	},
];

function normalizeMarkdown(value) {
	return `${value.replace(/\r\n?/g, "\n").trimEnd()}\n`;
}

function sha256(value) {
	return createHash("sha256").update(value).digest("hex");
}

async function fetchSource(source) {
	const response = await fetch(source.url, {
		redirect: "follow",
		headers: { "user-agent": "pi-openai-compaction-upstream-evidence/1" },
	});
	if (!response.ok)
		throw new Error(`${source.id}: HTTP ${response.status} from ${source.url}`);
	const contentType = response.headers.get("content-type") ?? "";
	if (!contentType.toLowerCase().startsWith("text/markdown")) {
		throw new Error(
			`${source.id}: expected text/markdown, received ${contentType || "no content type"}`,
		);
	}
	const content = normalizeMarkdown(await response.text());
	return {
		...source,
		finalUrl: response.url,
		content,
		sha256: sha256(content),
	};
}

async function update() {
	const fetched = await Promise.all(sources.map(fetchSource));
	for (const source of fetched) {
		const snapshotPath = join(root, source.path);
		await mkdir(dirname(snapshotPath), { recursive: true });
		await writeFile(snapshotPath, source.content, "utf8");
	}
	const manifest = {
		version: 1,
		retrievedAt: new Date().toISOString(),
		sources: fetched.map(({ id, url, finalUrl, path, sha256: hash }) => ({
			id,
			url,
			finalUrl,
			path,
			sha256: hash,
		})),
	};
	await writeFile(
		manifestPath,
		`${JSON.stringify(manifest, null, 2)}\n`,
		"utf8",
	);
	console.log(`Updated ${fetched.length} upstream documentation snapshots.`);
}

async function check() {
	const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
	const manifestById = new Map(
		manifest.sources?.map((source) => [source.id, source]) ?? [],
	);
	const temporaryRoot = await mkdtemp(
		join(tmpdir(), "pi-openai-compaction-upstream-"),
	);
	let failed = false;
	try {
		for (const source of await Promise.all(sources.map(fetchSource))) {
			const expected = manifestById.get(source.id);
			const snapshotPath = join(root, source.path);
			const snapshot = normalizeMarkdown(await readFile(snapshotPath, "utf8"));
			const snapshotHash = sha256(snapshot);
			if (
				!expected ||
				expected.url !== source.url ||
				expected.path !== source.path ||
				expected.sha256 !== snapshotHash
			) {
				failed = true;
				console.error(
					`${source.id}: committed snapshot does not match docs/upstream/manifest.json`,
				);
				continue;
			}
			if (snapshot === source.content) {
				console.log(`${source.id}: unchanged (${source.sha256})`);
				continue;
			}

			failed = true;
			console.error(
				`${source.id}: upstream documentation changed (${snapshotHash} -> ${source.sha256})`,
			);
			const currentPath = join(temporaryRoot, `${source.id}.current.md`);
			await writeFile(currentPath, source.content, "utf8");
			spawnSync(
				"git",
				["diff", "--no-index", "--", snapshotPath, currentPath],
				{ stdio: "inherit" },
			);
		}
	} finally {
		await rm(temporaryRoot, { recursive: true, force: true });
	}
	if (failed) {
		console.error(
			"Upstream evidence drift detected. Review the diff, then run `bun run upstream:update` explicitly.",
		);
		process.exitCode = 1;
	}
}

const command = process.argv[2];
if (command === "update") await update();
else if (command === "check") await check();
else throw new Error("Usage: node scripts/upstream-docs.mjs <check|update>");
