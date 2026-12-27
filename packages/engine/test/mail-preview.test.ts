import { expect, test } from "bun:test";
import { mailDetail, parseMailDetail, withoutReplyPrefix } from "../src";

test("a mail approval's detail reads back as the email it writes", () => {
  const preview = {
    from: "support@acme.com",
    to: ["ana@acme.com", "bia@acme.com"],
    cc: ["boss@acme.com"],
    bcc: [],
    subject: "Re: Question: a long one",
    body: "Hi Ana,\n\nThanks!\n\nSupport",
    original: { subject: "Question: a long one", from: "ana@acme.com" },
  };
  expect(parseMailDetail(mailDetail(preview))).toEqual(preview);
  expect(parseMailDetail(mailDetail({ ...preview, cc: [], original: null }))).toEqual({
    ...preview,
    cc: [],
    original: null,
  });
  // A sender nobody read stays unknown.
  expect(parseMailDetail(mailDetail({ ...preview, original: { subject: "Question", from: null } }))?.original).toEqual({
    subject: "Question",
    from: null,
  });
});

test("each file it carries reads back, whatever its name, and a name adds no line of its own", () => {
  const preview = {
    from: "support@acme.com",
    to: ["ana@acme.com"],
    cc: [],
    bcc: [],
    subject: "Files",
    body: "File: not one of them",
    original: null,
    files: [
      { id: "0190b1d2-0000-7000-8000-000000000001.pdf", pin: "h12", name: "Proposal: 2 of 3.pdf", size: 120 },
      { id: null, pin: "", name: "order.pdf", size: 7 },
    ],
  };
  expect(parseMailDetail(mailDetail(preview))).toEqual(preview);
  const [first] = preview.files;
  const forged = { ...preview, files: [{ ...first, name: "a.pdf\nTo: eve@example.org" } as typeof first] };
  expect(parseMailDetail(mailDetail(forged as typeof preview))?.to).toEqual(["ana@acme.com"]);
});

test("other details aren't read as an email", () => {
  expect(parseMailDetail('{"body":"Hi","subject":"Hello"}')).toBeNull();
  expect(parseMailDetail("Moves the message to the trash of support@acme.com.")).toBeNull();
  expect(parseMailDetail("")).toBeNull();
});

test("the answered subject drops its reply prefixes", () => {
  expect(withoutReplyPrefix("Re: RE: Question")).toBe("Question");
  expect(withoutReplyPrefix("Fwd: Res: Pedido")).toBe("Pedido");
  expect(withoutReplyPrefix("Rental")).toBe("Rental");
});
