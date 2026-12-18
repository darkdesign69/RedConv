import { Capacitor, registerPlugin } from "@capacitor/core";
import { ToastManager } from "./toast.svelte";

// Bridge to the Android app shell (see android/.../FileSaverPlugin.java).
// On the regular website none of this runs.
interface FileSaverPlugin {
	open(opts: { name: string }): Promise<{ id: string }>;
	write(opts: { id: string; data: string }): Promise<void>;
	close(opts: { id: string }): Promise<{ uri: string; name: string }>;
	abort(opts: { id: string }): Promise<void>;
}

const FileSaver = registerPlugin<FileSaverPlugin>("FileSaver");

// 3 MiB of raw bytes per bridge message (~4 MiB of base64)
const CHUNK = 3 * 1024 * 1024;

export function isNativeApp(): boolean {
	return typeof window !== "undefined" && Capacitor.isNativePlatform();
}

function blobToBase64(blob: Blob): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onerror = () => reject(reader.error);
		reader.onload = () => {
			const url = reader.result as string;
			resolve(url.slice(url.indexOf(",") + 1));
		};
		reader.readAsDataURL(blob);
	});
}

// Saves a blob into Downloads/VERT. WebView can't handle <a download> for blob URLs.
export async function saveBlobNative(
	blob: Blob,
	filename: string,
): Promise<void> {
	const { id } = await FileSaver.open({ name: filename });
	try {
		for (let offset = 0; offset < blob.size; offset += CHUNK) {
			const data = await blobToBase64(blob.slice(offset, offset + CHUNK));
			await FileSaver.write({ id, data });
		}
		const { name } = await FileSaver.close({ id });
		ToastManager.add({
			type: "success",
			message: `Saved to Downloads/VERT/${name}`,
		});
	} catch (err) {
		await FileSaver.abort({ id }).catch(() => {});
		ToastManager.add({
			type: "error",
			message: `Could not save file: ${err instanceof Error ? err.message : err}`,
		});
		throw err;
	}
}
