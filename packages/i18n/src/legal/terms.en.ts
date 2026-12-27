import type { LegalDocument } from "./types";

export const termsEn: LegalDocument = {
  title: "Terms of Use",
  summary: "The agreement for using agentes.chat: your workspace, your agents, and what each side is responsible for.",
  updated: "2026-12-26",
  sections: [
    {
      id: "agreement",
      heading: "1. Agreement",
      blocks: [
        'These Terms of Use (the "Terms") are a binding agreement between AGENTESCHAT, LLC, a Delaware limited liability company doing business as agentes.chat ("agentes.chat", "we", "us"), and the person or entity that creates an account or a workspace ("you"). By creating an account, joining a workspace, or otherwise using agentes.chat on the web, the Mac app or the phone app (the "Service"), you accept these Terms and our Privacy Policy. If you use the Service on behalf of a company or other entity, you represent that you have authority to bind it.',
        "You must be at least 18 years old and able to enter into a contract to use the Service.",
      ],
    },
    {
      id: "service",
      heading: "2. The Service",
      blocks: [
        "The Service is a workspace where people and AI agents work together. It includes channels, threads and direct messages, and agents with their own roles, instructions, memory and budgets. It also includes tasks, wiki, Drive, calendar and routines, approvals, connectors to other services, and the option to connect computers on which agents can work.",
        "The Service is new and still evolving: features may change, be limited or be removed. We may open new accounts only by invitation for a time, or to anyone who signs up. We will tell you in advance before removing something you rely on, where practicable.",
      ],
    },
    {
      id: "accounts",
      heading: "3. Accounts and workspaces",
      blocks: [
        "You are responsible for the accuracy of your account information, for the security of your credentials, and for all activity under your account. A workspace's owners and admins decide who joins it, what roles they have, which agents exist and what those agents may do. Where these Terms say a workspace owns, decides or answers for something, they mean the person or entity that created it, or on whose behalf it was created, acting through its owners and admins. Notify us promptly at security@agentes.chat if you believe an account, a key or a connected computer has been compromised.",
      ],
    },
    {
      id: "agents",
      heading: "4. Agents and what they do",
      blocks: [
        "Agents act on the instructions, permissions, connectors, budgets and computers that you and your workspace give them. What an agent does within those permissions, including messages it sends, code it changes, data it reads, writes or deletes, and commands it runs on a computer, is done on your workspace's behalf, and your workspace is responsible for it under these Terms. You can put a person or a role in charge of each agent. They receive its approval requests and alerts. With nobody in charge, your workspace's admins receive them. This decides who is asked. It does not change who is responsible: your workspace is, in every case. On agentes.chat Cloud, agents can have email addresses of their own. Anyone can write to them there, unless your workspace limits it, and they can answer by themselves.",
        "Actions that are hard to undo wait for a person's approval only if your workspace set that agent to ask. Approving one is your decision. The Service shows what will be done, but you are responsible for reviewing it.",
        "AI output can be wrong, incomplete or out of date, even when it sounds confident. Review what agents produce before relying on it, and do not use it as a substitute for professional advice (legal, medical, financial or otherwise) or as the only basis for decisions with legal or similarly significant effects on people.",
      ],
    },
    {
      id: "acceptable-use",
      heading: "5. Acceptable use",
      blocks: [
        "You agree not to use the Service, or let agents be used, to:",
        {
          list: [
            "break the law, infringe others' rights, or process personal data without a lawful basis",
            "send spam or unsolicited messages, or harass, threaten, deceive or impersonate anyone",
            "create or distribute malware, phishing, or content that sexualizes minors, promotes violence or is otherwise unlawful",
            "get around the Service's limits and safeguards, such as budgets, rate limits, approvals, permissions, or the checks on connected computers and databases",
            "attack the Service or others through it, including probing for vulnerabilities, overloading it, or planting instructions meant to take over other people's agents",
            "access a service, computer or data you are not authorized to use, or use a connected service against its own terms",
            "violate the usage policies of the AI model providers that run your agents.",
          ],
        },
        "We may suspend an agent, a connector or an account, with notice where practicable, when activity threatens the security, integrity or lawful operation of the Service or of others. We may investigate suspected violations of this section, including by reading Workspace Content as the Privacy Policy describes.",
      ],
    },
    {
      id: "content",
      heading: "6. Your content",
      blocks: [
        '"Workspace Content" means what you and the other people in your workspace put into the Service and what your agents produce in it. Your workspace owns its Workspace Content, and as between you and us, the output agents produce for you is yours, subject to the terms of the model provider that produced it. Output may be similar to what the same models produce for others.',
        "You grant us the limited rights needed to operate the Service: to store, process, transmit and display Workspace Content in order to run your workspace and agents, send it to the providers your agents use and to the companies that process it for us, as described in the Privacy Policy, provide support, keep the Service working and secure, enforce these Terms and comply with the law. We do not sell Workspace Content and do not use it to train machine-learning models.",
        "Your workspace is the controller of the personal data in its Workspace Content, and we process that data on its instructions as a processor, as described in Section 9 and the Privacy Policy. For trust and safety, the security of the Service and what the law requires of us, we act as a controller in our own right, as Section 6 of the Privacy Policy describes.",
      ],
    },
    {
      id: "third-parties",
      heading: "7. Model providers, connectors and your own accounts",
      blocks: [
        "Agents run on AI models from third parties (such as Anthropic, which makes Claude, and OpenAI), through an API key your workspace adds or an AI plan, such as Claude or ChatGPT, that someone in your workspace connects. Using that key or plan is also governed by your agreement with its provider, and you are responsible for following its terms and for its charges.",
        "Connectors give agents access to other services (such as GitHub, Google, Linear, Sentry or an email inbox). Those services are provided by third parties under their own terms. Their availability and what they do with data are outside our control.",
      ],
    },
    {
      id: "computers",
      heading: "8. Connected computers",
      blocks: [
        "If you connect a computer, you install software that lets agents run commands and use a browser on it, within the folders and permissions you set on that computer. You are responsible for the computer, for what you allow there, and for keeping backups of what matters. Permissions can only be widened on the computer itself, and you can disconnect it at any time.",
      ],
    },
    {
      id: "data-protection",
      heading: "9. Data processing",
      blocks: [
        'This section is the data processing agreement between us, as processor, and the person or entity your workspace belongs to (Section 3), as controller. In this section, "you" and "your workspace" mean that person or entity, acting through the workspace\'s owners and admins, not each member. It covers the personal data in your Workspace Content and is part of these Terms for every workspace, on every plan, with no separate document to ask for or sign. Where the GDPR, the UK GDPR or the LGPD applies to that data, each of us complies with its own obligations under that law. If you process data for someone else, such as a client, the client is the controller, you are its processor and we are your subprocessor, and you pass the client\'s instructions on to us. What we do as a controller (Section 6) is outside this section.',
        {
          list: [
            "**What we process.** We store, organize, transmit, show and delete Workspace Content, and run AI agents on it, to provide the Service as your workspace sets it up. The data is whatever your workspace puts in or connects, such as names, contact details, messages, files and what agents write and do. It is about the people in the workspace and anyone its content mentions, such as customers and suppliers, and it can include sensitive data if your workspace adds it. We process it for as long as the workspace exists, and then until it is deleted as described below.",
            "**Instructions.** We process this data, and transfer it to other countries, only on your documented instructions. These are the Terms, the Privacy Policy where it describes what we do for your workspace, the workspace's settings, what its people and agents do in the Service, and the support requests its members send us, each of which asks us to read what the request is about. If the law requires us to do anything else with it, we tell you first, unless that law forbids it. We also tell you at once if we believe an instruction breaks data protection law.",
            "**Confidentiality.** Everyone we authorize to work with this data, or with the systems that hold it, is bound to keep it confidential.",
            "**Security.** We protect all of this data, sensitive or not, with the measures in Section 8 of the Privacy Policy and with these: each workspace's data is kept apart from the others', roles and permissions limit what each member and agent can reach, our support tools record each read of Workspace Content before it happens, and we keep backups.",
            "**Subprocessors.** You authorize us to use other companies to process this data for us. Section 9 of the Privacy Policy lists them. It describes our network, hosting, storage, proxy and speech providers without their names, which we give you when you write to legal@agentes.chat. When we add or replace a company, we change that list, and the date at the top of the policy, before the company starts to process your Workspace Content. For one we don't name, the list says that it changed. That is how we tell you. If you object for a data protection reason, write to legal@agentes.chat. If we can't resolve it, you can end your use of the Service and delete the workspace. We use each company under the terms it has for its business customers, and we answer to you for what it does with this data as if we did it ourselves. The notification services of Apple, Google and your browser's maker are different: they deliver notifications under their own terms, and each person chooses which notifications to get. The model providers and services your workspace connects with its own key, plan or account work under your own agreement with them. They are not our subprocessors, and we don't answer for them.",
            "**Requests and assessments.** In the app, your workspace can see its content, except other people's direct messages, and can change or delete files, tasks, wiki pages, agents' memory and whole channels. For what the app can't correct or delete, such as a single message, write to privacy@agentes.chat and we do it for you. If someone writes to us about their data in your workspace, we pass the request on to you and help you answer it. We also help you with security, breach notices, impact assessments and consultations with authorities, with the information we have.",
            "**Breaches.** If we learn of a breach of this data, we tell your workspace without undue delay what happened, which data and people it affects, its likely effects and what we are doing about it. What we don't know yet, we add as we learn it.",
            "**Deletion and return.** Your workspace can read its content, download its files, and delete what the app lets it delete, or the whole workspace, at any time, unless we suspended it. If we did, or for a copy of what it can't take out itself, write to legal@agentes.chat and we do it for you. We give other people's direct messages only to the people in them, unless the law entitles your workspace to them. The record of an agent's work can still quote something you deleted: it goes with the workspace, or sooner if you ask us. Section 7 of the Privacy Policy says when content is deleted, also from backups and after a plan ends, and what we keep longer and why. If you ask when your workspace is deleted, we also delete then the copies we made to answer a support request or fix a fault. This section applies until the last copy is gone.",
            "**Information and audits.** Ask legal@agentes.chat for what you need to check that we comply with this section, and we give it to you. If that is not enough, if there are signs that we don't comply, or if an authority requires it, you or an independent auditor you choose can audit this processing, with inspections of our own premises included. At a subprocessor's premises, its own rules for audits apply. Audits are at your cost, at reasonable intervals or when there are such signs, with reasonable notice, and must keep other workspaces' data confidential.",
          ],
        },
        "**Transfers.** We are in the United States. Where the law requires safeguards to send us this data, the clauses below are part of these Terms, with you as the exporter and us as the importer. Accepting these Terms counts as signing them, for you and for us, on the day you create the workspace or, if it is older than this section, on the day it is first used with this section in force. This section gives the details they ask for: the data, the people, the purpose, the duration, the security measures and the subprocessors. The parties' details are those of your account and those in Section 18, with privacy@agentes.chat as our contact. The transfer is continuous.",
        {
          list: [
            "**European Economic Area.** The Standard Contractual Clauses of the European Commission (Implementing Decision (EU) 2021/914): https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj. Module Two applies where you are a controller, and Module Three where you process the data for someone else. In Clause 9(a), Option 2 applies: changes of subprocessors are shown as described above, and the time in advance is the time between that change and the day the company starts. Clause 7 and the option in Clause 11(a) do not apply. In Clause 17, Option 1 applies with the law of Ireland, and the courts in Clause 18(b) are those of Ireland. The supervisory authority is the one of the EU or EEA country where you are established or, if you are not established there, where your representative under Article 27 of the GDPR is. If you have neither, it is Ireland's Data Protection Commission.",
            "**United Kingdom.** The same clauses and choices, with Part 2: Mandatory Clauses of the Approved Addendum, being the template Addendum B.1.0 issued by the ICO and laid before Parliament in accordance with s119A of the Data Protection Act 2018 on 2 February 2022, as it is revised under Section 18 of those Mandatory Clauses. This section completes its tables, and neither party may end it under its Section 19.",
            "**Brazil.** The standard contractual clauses in Annex II of Resolution CD/ANPD 19/2024, whole and unchanged, are an annex to these Terms, in their official Portuguese text, which prevails over any translation: https://www.in.gov.br/en/web/dou/-/resolucao-cd/anpd-n-19-de-23-de-agosto-de-2024-580095396. This section fills in their Sections I and III. In Clause 3, Option B applies: we may pass all the kinds of data described above on to our subprocessors, for the purposes in their list and until the data is deleted. In Clause 4, Option A applies where you are a controller: you publish the information about the transfer, answer people's requests, and report security incidents to the ANPD and to the people affected, and we help you. Option B applies where you process the data for another controller, whose details you give us when we ask.",
          ],
        },
        "If this section and the rest of these Terms differ about this data, this section prevails. The limits in Section 14 still apply to claims between you and us under this section, except where the clauses above or the law don't allow it. The clauses above prevail over all of these Terms, and nothing in these Terms limits the rights they or the law give people. A change to these Terms under Section 17 can't weaken the clauses above or take away protection that data protection law requires.",
      ],
    },
    {
      id: "fees",
      heading: "10. Plans, payments and fair use",
      blocks: [
        "Each workspace pays for its own agentes.chat plan. These rules apply to every plan:",
        {
          list: [
            "**Seller.** Every purchase is made from, and billed by, AGENTESCHAT, LLC, a United States company organized in Delaware.",
            "**Prices.** Plans and their prices are on our pricing page. Prices are in US dollars, and taxes are added where they apply. Your bank or payment provider may charge its own fees on purchases from abroad, such as the IOF in Brazil.",
            "**Renewal.** A plan renews automatically each month or each year, depending on the period chosen, until it is canceled. We send a reminder before a yearly plan renews.",
            "**Cancellation.** You can cancel at any time, and the cancellation takes effect at the end of the period already paid. Then the workspace's agents stop, its computer is wiped 7 days later, and its conversations and files stay available to read and download for 90 days, after which they are deleted.",
            "**No refunds.** Each plan incurs operating costs from the moment it is bought, such as AI model usage, servers and the workspace's computer. For that reason, purchases are final and non-refundable, in whole or in part, including for the rest of a period after a cancellation. The only exception is a right to withdraw that the law of the country you live in gives you as a consumer, such as a consumer in Brazil within 7 days of the purchase: you can check whether it applies to you and claim it at https://billing.agentes.chat/refund.",
            "**Failed payments.** If a payment fails, we try again over the following days. If it still fails, the workspace is put on hold: its agents stop, and people can still read and write in it. Its computer is kept for 7 days, then released and wiped. Paying brings the workspace back, on a new computer if the old one was released.",
            "**Price changes.** We may change prices for new customers at any time. The price of a plan you already have changes only because of new taxes, from its next renewal, with at least 30 days' notice.",
            "**Fair use.** Some features run on AI services we provide at no extra charge, such as choosing which agent answers, judging memories and actions, and finding what to click on a screen. We may limit them for a workspace whose use is far above normal.",
            "**Budgets.** Budgets set per workspace and per agent stop agents' model usage when they are reached. They are part of the Service, not a defect of it. Charges a provider makes for your own key or AI plan are between you and that provider.",
          ],
        },
      ],
    },
    {
      id: "ip",
      heading: "11. Intellectual property and feedback",
      blocks: [
        "Except for your Workspace Content, we and our licensors keep all rights, title and interest in the Service, including its software, design and the agentes.chat name and marks. Feedback you choose to send us may be used without obligation to you.",
      ],
    },
    {
      id: "termination",
      heading: "12. Term and termination",
      blocks: [
        "You may stop using the Service and delete your account at any time in the app. Your account is removed 7 days later, and you can restore it until then. We may suspend or end your access for material breach of these Terms, where required by law, or with 30 days' notice if we discontinue the Service. When we end the Service for reasons other than your breach, we will make your Workspace Content available for export for 30 days, then delete it as described in the Privacy Policy. Sections that by their nature survive termination (including 6, 9, 11, 13, 14 and 15) do so.",
      ],
    },
    {
      id: "disclaimers",
      heading: "13. Disclaimers",
      blocks: [
        'The Service, including everything agents produce and do, is provided "as is" and "as available". We do not warrant that the Service or agents will be uninterrupted, error-free, accurate or fit for your purposes. To the maximum extent permitted by law, we disclaim all implied warranties, including merchantability, fitness for a particular purpose and non-infringement.',
      ],
    },
    {
      id: "liability",
      heading: "14. Limitation of liability",
      blocks: [
        "To the maximum extent permitted by law, neither party is liable for indirect, incidental, special, consequential or punitive damages, or for lost profits, revenue or data. To the same extent, our aggregate liability arising out of the Service is limited to the amounts you paid us in the twelve months before the event giving rise to the claim (or USD 100 if you paid nothing). These limits do not apply to your payment obligations, your breach of Section 5, or liability that cannot be limited by law.",
      ],
    },
    {
      id: "indemnification",
      heading: "15. Indemnification",
      blocks: [
        "You will defend and indemnify us against third-party claims arising from your Workspace Content, from what your agents did within the permissions you gave them, or from your breach of Section 5.",
      ],
    },
    {
      id: "law",
      heading: "16. Governing law",
      blocks: [
        "These Terms, and every purchase made under them, are governed by the laws of the United States and the State of Delaware, excluding conflict-of-law rules, and, except for customers in Brazil, the parties submit to the exclusive jurisdiction of the state and federal courts located in Delaware. Para clientes no Brasil, fica eleito o foro da Comarca da Capital do Estado de São Paulo, com renúncia a qualquer outro.",
      ],
    },
    {
      id: "changes",
      heading: "17. Changes to these Terms",
      blocks: [
        "We may update these Terms. Continued use after an update is acceptance. The current version always lives at this page. If a translation and the English version differ, the English version prevails, except where the law requires otherwise.",
      ],
    },
    {
      id: "contact",
      heading: "18. Contact",
      blocks: [
        "AGENTESCHAT, LLC, doing business as agentes.chat. Notices: 2810 North Church Street, Ste 91038, Wilmington, DE 19802, USA · legal@agentes.chat · Help with the Service: support@agentes.chat · Everything else: hello@agentes.chat",
      ],
    },
  ],
};
