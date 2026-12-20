/**
 * Settings › This computer › Folders and tools (ADR 0265 §6): what agents of every workspace use here. The tools (the
 * browser, Commands, the coding programs and their accounts), the folders allowed for them, and the phones plugged
 * into this computer.
 */
import { useSnapshot } from "../../app";
import { pairedHomes } from "../../control/store";
import { AgentFolders, Folders } from "./Folders";
import { Phones } from "./ThisMac";
import { Tools } from "./Tools";

export function Access() {
  const homes = pairedHomes(useSnapshot());
  return (
    <>
      <div className="dk-group" data-focus="tools">
        <Tools />
      </div>
      {homes.length > 0 && (
        <>
          <div className="dk-group" data-focus="folders">
            <Folders />
          </div>
          <div className="dk-group" data-focus="agentfolders">
            <AgentFolders />
          </div>
          <Phones homes={homes} />
        </>
      )}
    </>
  );
}
