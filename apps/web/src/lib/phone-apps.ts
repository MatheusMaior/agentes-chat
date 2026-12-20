import { instanceQuery } from "@agenteschat/client";
import { type PhoneStore, phoneStores } from "@agenteschat/client/lib/phone-apps";
import { useQuery } from "@tanstack/react-query";
import { useApi } from "@/api/context";

export { type PhoneStore, phoneStores };

/** `phoneStores` for the server this page is open on. */
export function usePhoneStores(): PhoneStore[] {
  const instance = useQuery(instanceQuery(useApi()));
  return phoneStores(instance.data?.cloud === true);
}
