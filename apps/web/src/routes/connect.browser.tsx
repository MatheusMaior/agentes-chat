import { createFileRoute } from "@tanstack/react-router";
import { ConnectBrowserPage } from "@/pages/ConnectBrowserPage";

/** Connects the browser it opens in, for a person signed in elsewhere: the invite in the fragment (ConnectBrowserPage). */
export const Route = createFileRoute("/connect/browser")({ component: ConnectBrowserPage });
