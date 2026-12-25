import { PluginSignInReturn } from "@/features/connectors/PluginReturn";

/** `agenteschat://connectors/plugin-return?state=…&code=…`: X's sign-in for a plugin, back to the app by its link. */
export default function PluginReturnRoute() {
  return <PluginSignInReturn />;
}
