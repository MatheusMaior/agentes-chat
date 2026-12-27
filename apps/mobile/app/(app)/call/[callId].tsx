import { useIsFocused, useLocalSearchParams, useNavigation, useRoute } from "expo-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CallScreen } from "@/features/calls/CallScreen";
import { callPageCovers, holdCallPage } from "@/features/calls/page";

/**
 * A call over every screen (ADR 0298): it rings, it is on, or it ended. A ringing call's push opens it here, and its
 * Answer button with `answer=1`: answered as it opens. There is one of these at most (`holdCallPage`): another call
 * asked for meanwhile takes its place in here, and what lies over it goes.
 */
export default function CallRoute() {
  const { callId = "", answer } = useLocalSearchParams<{ callId: string; answer?: string }>();
  const navigation = useNavigation();
  const { name } = useRoute();
  /** Answer pressed again on the notification of the call shown: the address says nothing new. */
  const [again, setAgain] = useState(0);
  const now = useRef({ callId, answer, covered: false });
  now.current = { callId, answer, covered: !useIsFocused() };
  // Before anything it draws asks for a call: a page that opens on another workspace's goes there at once.
  const hold = useRef<ReturnType<typeof holdCallPage>>(null);
  useLayoutEffect(() => {
    hold.current = holdCallPage((params) => {
      const { covered, ...shown } = now.current;
      if (covered) navigation.dispatch({ type: "POP_TO", payload: { name } });
      // The same call asked for with no answer (its ring, heard) takes back none that this page has yet to act on.
      if (params.callId !== shown.callId || (params.answer && params.answer !== shown.answer))
        navigation.setParams({ answer: undefined, ...params } as never);
      else if (params.answer) setAgain((n) => n + 1);
    });
    return hold.current.gone;
  }, [navigation, name]);
  useEffect(() => navigation.addListener("sheetDidPresent" as never, callPageCovers), [navigation]);
  // Put away by a swipe or Android's back: gone in a moment.
  useEffect(() => navigation.addListener("sheetWillDismiss" as never, () => hold.current?.leaves()), [navigation]);
  return <CallScreen key={callId} callId={callId} answer={answer === "1" ? 1 + again : 0} />;
}
