import { Unzip, UnzipInflate, UnzipPassThrough, unzipSync } from "fflate";

// Builds a PDF (one image per page) from images and/or zip files full of images.
// Everything runs on-device. JPEGs are embedded untouched, other formats are
// decoded by the browser and re-encoded as JPEG. Page data is kept as Blobs so
// hundreds of photos don't have to sit in RAM at once.

export type PageSize = "fit" | "a4";

export interface PdfOptions {
	pageSize: PageSize;
	/** JPEG quality (0-1) used when a non-JPEG image has to be re-encoded */
	quality: number;
	/** override how non-JPEG images get turned into JPEG (used for tests) */
	decode?: (blob: Blob, quality: number) => Promise<DecodedImage>;
}

export interface DecodedImage {
	blob: Blob;
	width: number;
	height: number;
	comps: 1 | 3;
}

export interface PdfProgress {
	phase: "reading" | "writing";
	done: number;
	total?: number;
	name?: string;
}

export interface PdfResult {
	blob: Blob;
	pages: number;
	skipped: string[];
}

interface PageImage extends DecodedImage {
	name: string;
}

const IMAGE_EXT = /\.(jpe?g|png|webp|gif|bmp|avif)$/i;
const MAX_CANVAS_SIDE = 6000;

export function isZipFile(file: File): boolean {
	return /\.zip$/i.test(file.name) || file.type === "application/zip";
}

function isImageName(name: string): boolean {
	if (!IMAGE_EXT.test(name)) return false;
	const base = name.split("/").pop() ?? name;
	return !(
		name.startsWith("__MACOSX/") ||
		base.startsWith("._") ||
		base === ".DS_Store"
	);
}

// ---------- JPEG header parsing ----------

interface JpegInfo {
	width: number;
	height: number;
	comps: number;
	orientation: number;
	adobeTransform: number;
}

function readExifOrientation(b: Uint8Array, start: number, end: number): number {
	// start points at "Exif\0\0"
	if (
		end - start < 14 ||
		b[start] !== 0x45 ||
		b[start + 1] !== 0x78 ||
		b[start + 2] !== 0x69 ||
		b[start + 3] !== 0x66
	)
		return 1;
	const t = start + 6;
	const little = b[t] === 0x49;
	const u16 = (o: number) =>
		little ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1];
	const u32 = (o: number) =>
		little
			? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0
			: ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
	const ifd = t + u32(t + 4);
	if (ifd + 2 > end) return 1;
	const count = u16(ifd);
	for (let i = 0; i < count; i++) {
		const e = ifd + 2 + i * 12;
		if (e + 12 > end) break;
		if (u16(e) === 0x0112) return u16(e + 8) || 1;
	}
	return 1;
}

export function parseJpeg(b: Uint8Array): JpegInfo | null {
	if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return null;
	let i = 2;
	let orientation = 1;
	let adobeTransform = -1;
	while (i + 4 <= b.length) {
		if (b[i] !== 0xff) {
			i++;
			continue;
		}
		const marker = b[i + 1];
		if (marker === 0xff) {
			i++;
			continue;
		}
		if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
			i += 2;
			continue;
		}
		const len = (b[i + 2] << 8) | b[i + 3];
		if (marker === 0xe1) {
			orientation = readExifOrientation(b, i + 4, i + 2 + len);
		} else if (
			marker === 0xee &&
			len >= 14 &&
			b[i + 4] === 0x41 &&
			b[i + 5] === 0x64 &&
			b[i + 6] === 0x6f
		) {
			adobeTransform = b[i + 15];
		} else if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
			return {
				height: (b[i + 5] << 8) | b[i + 6],
				width: (b[i + 7] << 8) | b[i + 8],
				comps: b[i + 9],
				orientation,
				adobeTransform,
			};
		} else if (marker >= 0xc3 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return null; // lossless / arithmetic coded, let the browser decode it
		}
		i += 2 + len;
	}
	return null;
}

// ---------- decoding non-JPEG images (browser only) ----------

export async function canvasDecode(
	blob: Blob,
	quality: number,
): Promise<DecodedImage> {
	// createImageBitmap applies EXIF rotation for us
	const bmp = await createImageBitmap(blob);
	try {
		const scale = Math.min(1, MAX_CANVAS_SIDE / Math.max(bmp.width, bmp.height));
		const width = Math.max(1, Math.round(bmp.width * scale));
		const height = Math.max(1, Math.round(bmp.height * scale));
		const canvas = document.createElement("canvas");
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext("2d");
		if (!ctx) throw new Error("canvas not available");
		ctx.fillStyle = "#ffffff"; // flatten transparency onto white
		ctx.fillRect(0, 0, width, height);
		ctx.drawImage(bmp, 0, 0, width, height);
		const out = await new Promise<Blob | null>((res) =>
			canvas.toBlob(res, "image/jpeg", quality),
		);
		canvas.width = canvas.height = 0;
		if (!out) throw new Error("could not encode image");
		return { blob: out, width, height, comps: 3 };
	} finally {
		bmp.close();
	}
}

async function toPageImage(
	name: string,
	data: Uint8Array,
	opts: PdfOptions,
): Promise<PageImage> {
	const info = parseJpeg(data);
	const direct =
		info &&
		(info.comps === 1 || info.comps === 3) &&
		info.orientation === 1 &&
		!(info.comps === 3 && info.adobeTransform === 0) &&
		info.width > 0 &&
		info.height > 0;
	if (direct && info) {
		return {
			name,
			blob: new Blob([data as BlobPart], { type: "image/jpeg" }),
			width: info.width,
			height: info.height,
			comps: info.comps as 1 | 3,
		};
	}
	const decoded = await (opts.decode ?? canvasDecode)(
		new Blob([data as BlobPart]),
		opts.quality,
	);
	return { name, ...decoded };
}

// ---------- reading sources ----------

function concat(chunks: Uint8Array[]): Uint8Array {
	if (chunks.length === 1) return chunks[0];
	let size = 0;
	for (const c of chunks) size += c.length;
	const out = new Uint8Array(size);
	let o = 0;
	for (const c of chunks) {
		out.set(c, o);
		o += c.length;
	}
	return out;
}

type Entry = { name: string; data: Uint8Array };

// streams the zip so only a small part of it is in memory at a time
async function streamZip(
	file: File,
	onEntry: (e: Entry) => Promise<void>,
): Promise<void> {
	const uz = new Unzip();
	uz.register(UnzipInflate);
	uz.register(UnzipPassThrough);
	const ready: Entry[] = [];
	let failure: Error | null = null;

	uz.onfile = (f) => {
		if (!isImageName(f.name)) return; // never started = skipped
		const chunks: Uint8Array[] = [];
		f.ondata = (err, chunk, final) => {
			if (err) {
				failure = err;
				return;
			}
			chunks.push(chunk);
			if (final) ready.push({ name: f.name, data: concat(chunks) });
		};
		f.start();
	};

	const reader = file.stream().getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) uz.push(new Uint8Array(0), true);
		else uz.push(value, false);
		if (failure) throw failure;
		while (ready.length) await onEntry(ready.shift()!);
		if (done) break;
	}
}

// slower path for odd zips that can't be streamed (needs the whole file in memory)
async function readZipWhole(
	file: File,
	onEntry: (e: Entry) => Promise<void>,
): Promise<void> {
	const buf = new Uint8Array(await file.arrayBuffer());
	const names: string[] = [];
	unzipSync(buf, {
		filter: (f) => {
			if (isImageName(f.name)) names.push(f.name);
			return false;
		},
	});
	for (const name of names) {
		const out = unzipSync(buf, { filter: (f) => f.name === name });
		if (out[name]) await onEntry({ name, data: out[name] });
	}
}

// ---------- PDF writing ----------

function buildPdf(pages: PageImage[], size: PageSize): Blob {
	const enc = new TextEncoder();
	const parts: BlobPart[] = [];
	const offsets: number[] = [];
	let pos = 0;

	const put = (p: string | Blob | Uint8Array) => {
		if (typeof p === "string") {
			const u = enc.encode(p);
			parts.push(u as BlobPart);
			pos += u.length;
		} else if (p instanceof Blob) {
			parts.push(p);
			pos += p.size;
		} else {
			parts.push(p as BlobPart);
			pos += p.length;
		}
	};
	const begin = (n: number) => {
		offsets[n] = pos;
		put(`${n} 0 obj\n`);
	};
	const f = (n: number) => n.toFixed(2);

	put("%PDF-1.4\n");
	put(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

	begin(1);
	put("<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

	const kids: string[] = [];
	pages.forEach((img, i) => {
		const pageObj = 3 + i * 3;
		const contentObj = pageObj + 1;
		const imageObj = pageObj + 2;
		kids.push(`${pageObj} 0 R`);

		let pw: number, ph: number, dx: number, dy: number, dw: number, dh: number;
		if (size === "a4") {
			const landscape = img.width > img.height;
			pw = landscape ? 841.89 : 595.28;
			ph = landscape ? 595.28 : 841.89;
			const margin = 18;
			const s = Math.min((pw - margin * 2) / img.width, (ph - margin * 2) / img.height);
			dw = img.width * s;
			dh = img.height * s;
			dx = (pw - dw) / 2;
			dy = (ph - dh) / 2;
		} else {
			// 1 pixel = 0.75pt (96 dpi), capped at the PDF page limit
			const s = Math.min(0.75, 14400 / Math.max(img.width, img.height));
			pw = dw = img.width * s;
			ph = dh = img.height * s;
			dx = dy = 0;
		}

		begin(pageObj);
		put(
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f(pw)} ${f(ph)}] ` +
				`/Resources << /XObject << /Im0 ${imageObj} 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`,
		);

		const content = `q ${f(dw)} 0 0 ${f(dh)} ${f(dx)} ${f(dy)} cm /Im0 Do Q`;
		begin(contentObj);
		put(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);

		begin(imageObj);
		put(
			`<< /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} ` +
				`/ColorSpace /${img.comps === 1 ? "DeviceGray" : "DeviceRGB"} /BitsPerComponent 8 ` +
				`/Filter /DCTDecode /Length ${img.blob.size} >>\nstream\n`,
		);
		put(img.blob);
		put("\nendstream\nendobj\n");
	});

	begin(2);
	put(`<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${pages.length} >>\nendobj\n`);

	const count = 3 + pages.length * 3;
	const xrefPos = pos;
	let xref = `xref\n0 ${count}\n0000000000 65535 f \n`;
	for (let n = 1; n < count; n++) {
		xref += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
	}
	put(xref);
	put(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`);

	return new Blob(parts, { type: "application/pdf" });
}

// ---------- main entry ----------

export async function imagesToPdf(
	files: File[],
	opts: PdfOptions,
	onProgress?: (p: PdfProgress) => void,
): Promise<PdfResult> {
	const pages: PageImage[] = [];
	const skipped: string[] = [];

	const add = async (e: Entry) => {
		onProgress?.({ phase: "reading", done: pages.length, name: e.name });
		try {
			pages.push(await toPageImage(e.name, e.data, opts));
		} catch {
			skipped.push(e.name);
		}
	};

	for (const file of files) {
		if (isZipFile(file)) {
			const mark = pages.length;
			const skipMark = skipped.length;
			try {
				await streamZip(file, add);
			} catch {
				// not streamable, start this zip again the slow way
				pages.length = mark;
				skipped.length = skipMark;
				await readZipWhole(file, add);
			}
		} else if (isImageName(file.name) || file.type.startsWith("image/")) {
			await add({
				name: file.name,
				data: new Uint8Array(await file.arrayBuffer()),
			});
		} else {
			skipped.push(file.name);
		}
	}

	if (!pages.length) throw new Error("No images found");

	pages.sort((a, b) =>
		a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
	);
	onProgress?.({ phase: "writing", done: pages.length, total: pages.length });
	return { blob: buildPdf(pages, opts.pageSize), pages: pages.length, skipped };
}
