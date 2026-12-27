import type { Meta } from "@storybook/react-vite";
import { email } from "./email";

const meta = {
  title: "Email/Joining",
  tags: ["long-text"],
  parameters: { layout: "fullscreen" },
} satisfies Meta;
export default meta;

export const Invitation = email("invitation");
export const InvitationWithNoteAndStart = email("invitation-start");
export const InvitationLongNameNoInviter = email("invitation-long-name");
export const InviteRequest = email("invite_request");
export const JoinRequest = email("join_request");
export const JoinRequestOutsideCollaborator = email("join_request-outside");
export const JoinCode = email("join_code");
export const JoinAnswer = email("join_answer");
export const JoinAnswerDenied = email("join_answer-denied");
export const WaitlistConfirm = email("waitlist_confirm");
export const PartnerWaitlist = email("partner_waitlist");
export const EarlyAccess = email("early_access");
export const EarlyAccessAllowed = email("early_access_allowed");
