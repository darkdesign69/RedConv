<script lang="ts">
	import { imagesToPdf, isZipFile, type PageSize } from "#lib/util/images-to-pdf";
	import { isNativeApp, saveBlobNative } from "#lib/util/native";
	import { FileTextIcon } from "@lucide/svelte";

	let files = $state<File[]>([]);
	let pageSize = $state<PageSize>("fit");
	let quality = $state(0.92);
	let busy = $state(false);
	let status = $state("");
	let error = $state("");
	let result = $state<{ blob: Blob; name: string; pages: number } | null>(null);
	let input: HTMLInputElement;

	function pick(e: Event) {
		const list = (e.currentTarget as HTMLInputElement).files;
		files = list ? Array.from(list) : [];
		result = null;
		error = "";
		status = "";
	}

	function pdfName(): string {
		const zip = files.find(isZipFile);
		const base = zip ? zip.name.replace(/\.zip$/i, "") : "images";
		return `RedConv_${base}.pdf`;
	}

	async function save(blob: Blob, name: string) {
		if (isNativeApp()) {
			await saveBlobNative(blob, name);
			return;
		}
		const url = URL.createObjectURL(blob);
		const a = document.createElement("a");
		a.href = url;
		a.download = name;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 30000);
	}

	async function create() {
		if (!files.length || busy) return;
		busy = true;
		error = "";
		result = null;
		status = "Reading images...";
		try {
			const r = await imagesToPdf(files, { pageSize, quality }, (p) => {
				status =
					p.phase === "reading"
						? `Reading image ${p.done + 1}${p.name ? ` (${p.name.split("/").pop()})` : ""}...`
						: `Writing PDF (${p.total} pages)...`;
			});
			const name = pdfName();
			result = { blob: r.blob, name, pages: r.pages };
			status = `Done: ${r.pages} pages${r.skipped.length ? `, ${r.skipped.length} file(s) skipped` : ""}.`;
			await save(r.blob, name);
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
			status = "";
		} finally {
			busy = false;
		}
	}
</script>

<div class="flex h-full flex-col items-center">
	<h1 class="mb-6 hidden text-[40px] leading-[72px] tracking-tight md:block">
		<FileTextIcon size="40" class="-mt-2 mr-2 inline-block" />
		Images to PDF
	</h1>

	<div class="flex w-full max-w-[720px] flex-col gap-4 p-4 pb-32 md:py-0">
		<div class="rounded-2xl bg-panel p-6 shadow-panel">
			<p class="mb-4 text-lg font-normal">
				Pick a <b>.zip</b> full of images, or select many images at once. They
				become one PDF, one image per page, sorted by file name. Everything is done on
				your device.
			</p>

			<input
				bind:this={input}
				type="file"
				multiple
				accept=".zip,application/zip,image/*"
				class="hidden"
				onchange={pick}
			/>
			<button
				class="w-full rounded-xl bg-accent-pink px-5 py-4 text-lg font-medium text-black"
				onclick={() => input.click()}
				disabled={busy}
			>
				{files.length ? "Choose different files" : "Choose zip / images"}
			</button>

			{#if files.length}
				<p class="mt-3 break-all text-base font-normal">
					{files.length === 1
						? files[0].name
						: `${files.length} files selected`}
					({(files.reduce((s, f) => s + f.size, 0) / 1048576).toFixed(1)} MB)
				</p>
			{/if}
		</div>

		<div class="rounded-2xl bg-panel p-6 shadow-panel">
			<label class="mb-4 flex flex-col gap-2 text-lg font-normal">
				Page size
				<select
					bind:value={pageSize}
					class="rounded-xl bg-button px-4 py-3"
					disabled={busy}
				>
					<option value="fit">Same as each image</option>
					<option value="a4">A4 (image centred on the page)</option>
				</select>
			</label>
			<label class="flex flex-col gap-2 text-lg font-normal">
				Quality when converting PNG/WebP/etc: {Math.round(quality * 100)}%
				<input
					type="range"
					min="0.5"
					max="1"
					step="0.01"
					bind:value={quality}
					disabled={busy}
				/>
			</label>
			<p class="mt-2 text-sm font-normal opacity-70">
				JPEG photos are added to the PDF without any quality loss.
			</p>
		</div>

		<button
			class="w-full rounded-xl bg-accent-blue px-5 py-4 text-lg font-medium text-black disabled:opacity-50"
			onclick={create}
			disabled={!files.length || busy}
		>
			{busy ? "Working..." : "Create PDF"}
		</button>

		{#if status}
			<p class="break-all text-center text-base font-normal">{status}</p>
		{/if}
		{#if error}
			<p class="text-center text-base font-normal text-accent-red">{error}</p>
		{/if}
		{#if result && !busy}
			<button
				class="w-full rounded-xl bg-accent-green px-5 py-4 text-lg font-medium text-black"
				onclick={() => result && save(result.blob, result.name)}
			>
				Save PDF again
			</button>
		{/if}
	</div>
</div>
