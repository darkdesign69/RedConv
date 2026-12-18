import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
	appId: "sh.vert.app",
	appName: "RedConv",
	webDir: "build",
	android: {
		allowMixedContent: false,
		backgroundColor: "#ffffff",
	},
};

export default config;
