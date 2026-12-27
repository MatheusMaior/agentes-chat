import type { EmailWords } from "./index";

/**
 * The emails in ja: whatever is here replaces English, word group by word group (`deepMerge`); write a count's
 * forms with `plural("ja", n, { one, few, many, other })` from `@agenteschat/i18n/format`.
 * Japanese has no plural forms: `n === 1` only picks the wording English uses for a single item.
 */
export const words: EmailWords = {
  sentBy: (host) =>
    host
      ? ["このメールは ", { nobr: host }, " の agentes.chat サーバーから送信されました。"]
      : "このメールは agentes.chat から送信されました。",
  fallback: "ボタンが動かない場合は、このアドレスをブラウザにコピーしてください:",
  help: {
    replyOrApp: ["ご不明な点は、このメールに返信するか、アプリの", { b: "お問い合わせ" }, "からご連絡ください。"],
    app: ["ご不明な点は、アプリの", { b: "お問い合わせ" }, "からご連絡ください。"],
    write: (email) => ["ご不明な点は ", { mail: email }, "までご連絡ください。"],
  },
  role: { owner: "オーナー", member: "メンバー" },
  anAgent: "エージェント",
  someone: "誰か",
  verify: {
    subject: "agentes.chat のメールアドレスを確認してください",
    preheader: "ワンクリックでこのアドレスを確認できます。リンクの有効期限は1時間です。",
    headline: "メールアドレスを確認してください",
    body: "あと一歩です。このアドレスがあなたのものか確認してください。",
    button: "メールアドレスを確認",
    small: "リンクの有効期限は1時間です。心当たりがない場合は、このメールを無視してください。",
    why: (host) =>
      host
        ? ["このアドレスで ", { nobr: host }, " に登録があったため、このメールをお送りしています。"]
        : "このアドレスで agentes.chat に登録があったため、このメールをお送りしています。",
  },
  reset: {
    subject: "agentes.chat のパスワードを再設定してください",
    preheader: "新しいパスワードを設定してください。リンクの有効期限は1時間です。",
    headline: "新しいパスワードを設定",
    body: "このアドレスのパスワード再設定のリクエストを受け付けました。",
    button: "新しいパスワードを設定",
    small: "リンクの有効期限は1時間です。心当たりがない場合は、このメールを無視してください。",
    why: (host) =>
      host
        ? [{ nobr: host }, " でこのアドレスのパスワード再設定がリクエストされたため、このメールをお送りしています。"]
        : "agentes.chat でこのアドレスのパスワード再設定がリクエストされたため、このメールをお送りしています。",
  },
  invitation: {
    subject: "agentes.chat のワークスペースに招待されました",
    preheader: "7日以内に、このメールアドレスで承諾してください。",
    headline: "ワークスペースに招待されました",
    body: (inviter, email, org, role) =>
      inviter
        ? [{ b: inviter }, `${email ? ` (${email})` : ""} から、`, { b: org }, ` に${role}として招待されました。`]
        : [{ b: org }, ` があなたを${role}として招待しています。`],
    starts: (channels, agents) => [
      ...(channels ? ["最初から ", ...channels, " に参加します。"] : []),
      ...(agents ? [...agents, " と一緒に働きます。"] : []),
    ],
    more: (n) => `ほか${n}件`,
    arrive:
      "参加すると、あなたの AI がいちばん時間を取られている作業を見つけて、それを任せるエージェントを提案します。",
    noteFrom: (inviter, note) => [{ b: inviter ? `${inviter}: ` : "メッセージ: " }, `「${note}」`],
    button: "招待を承諾",
    small: "招待の有効期限は7日間です。このメールアドレスで承諾してください。",
    why: (org) => `${org} のメンバーがこのアドレスを招待したため、このメールをお送りしています。`,
    personal: {
      body: (inviter, email) =>
        inviter
          ? [{ b: inviter }, `${email ? ` (${email})` : ""} から、agentes.chat の個人ワークスペースに招待されました。`]
          : "agentes.chat の個人ワークスペースに招待されました。",
      why: () => "誰かがこのアドレスを個人ワークスペースに招待したため、このメールをお送りしています。",
    },
  },
  inviteRequest: {
    subject: "新しい招待のリクエストが届きました",
    preheader: "招待の期限が切れています。新しい招待を送れます。",
    headline: "新しい招待のリクエストが届きました",
    body: (email, org) =>
      email
        ? [{ b: email }, " が ", { b: org }, " への期限切れの招待を開き、新しい招待をリクエストしました。"]
        : [{ b: org }, " への期限切れの招待リンクを持つ人が、新しい招待をリクエストしました。"],
    next: "心当たりのある人なら、新しい招待を送ってください。",
    button: "新しい招待を送る",
    why: (org) => `この招待を作成したか、${org} のメンバーを管理しているため、このメールをお送りしています。`,
    personal: {
      body: (email) =>
        email
          ? [{ b: email }, " があなたのワークスペースへの期限切れの招待を開き、新しい招待をリクエストしました。"]
          : "あなたのワークスペースへの期限切れの招待リンクを持つ人が、新しい招待をリクエストしました。",
      why: () =>
        "この招待を作成したか、あなたのワークスペースに参加する人を管理しているため、このメールをお送りしています。",
    },
  },
  calendar: {
    subject: "イベントに招待されました",
    preheader: (when) => `${when}。カレンダーで確認できます。`,
    headline: "イベントに招待されました",
    facts: { event: "イベント", when: "日時", org: "ワークスペース", by: "招待した人" },
    someone: "誰か",
    button: "イベントを見る",
    why: (org) => `${org} のメンバーがあなたをイベントに招待したため、このメールをお送りしています。`,
    personal: {
      why: () => "あなたのワークスペースの誰かがあなたをイベントに招待したため、このメールをお送りしています。",
    },
  },
  waitlist: {
    subject: "agentes.chat の待機リストへの登録を確認してください",
    preheader: "ワンクリックで登録が確定します。",
    headline: "待機リストへの登録を確認",
    body: (email) =>
      email
        ? [{ b: email }, " を agentes.chat の待機リストに追加するリクエストを受け付けました。"]
        : "このアドレスを agentes.chat の待機リストに追加するリクエストを受け付けました。",
    button: "メールアドレスを確認",
    small: "リンクの有効期限は48時間です。心当たりがない場合は、このメールを無視してください。",
    why: "このアドレスが agentes.chat の待機リストに入力されたため、このメールをお送りしています。",
  },
  partnerWaitlist: {
    subject: "パートナープログラムへの登録を受け付けました",
    preheader: "第1期の募集が始まったらお知らせします。",
    headline: "登録を受け付けました",
    body: "agentes.chat パートナープログラムの待機リストに追加しました。第1期の募集はまだ始まっておらず、日程も決まっていません。",
    next: "プロフィールを確認します。第1期の募集が始まったら、このアドレスと WhatsApp にお知らせします。",
    why: "このアドレスが agentes.chat パートナープログラムの登録フォームに入力されたため、このメールをお送りしています。心当たりがない場合は、このメールを無視してください。",
  },
  earlyAccess: {
    subject: "agentes.chat への招待が届きました",
    preheader: (days) => `${days}日以内に、このメールアドレスでアカウントを作成してください。`,
    headline: "利用の準備ができました",
    body: (email) => [{ b: email }, " で agentes.chat のアカウントとワークスペースを作成できるようになりました。"],
    button: "アカウントを作成",
    small: (days) => `リンクの有効期限は${days}日間で、このアドレス専用です。`,
    why: "このアドレスが agentes.chat の待機リストに登録されているか、agentes.chat に招待されたため、このメールをお送りしています。",
  },
  earlyAccessAllowed: {
    subject: "自分のワークスペースを作成できるようになりました",
    preheader: "今お持ちのアカウントでログインして、設定してください。",
    headline: "自分のワークスペースを作成",
    body: (email) => ["アカウント ", { b: email }, " で、自分のワークスペースを作成できるようになりました。"],
    button: "ワークスペースを作成",
    why: "このアカウントに agentes.chat の早期アクセスが付与されたため、このメールをお送りしています。",
  },
  budget: {
    subject: {
      warning: "エージェントが今月の予算の80%を超えました",
      exhausted: "エージェントが停止しました: 今月の予算に達しました",
    },
    preheader: {
      warning: "100%に達すると、月が替わるか上限が引き上げられるまで停止します。",
      exhausted: "月が替わるか上限が引き上げられるまで応答しません。",
    },
    headline: { warning: "エージェントが予算の80%を超えました", exhausted: "エージェントが予算に達しました" },
    used: (pct, org) => `今月の予算の${pct}を使用 · ${org}`,
    warning: "100%に達すると停止し、チャンネルでお知らせします。上限は管理者がエージェントのページで変更できます。",
    exhausted: "月が替わるか、管理者が上限を引き上げるまで応答しません。",
    button: "予算を見る",
    why: (org) => `このエージェントのオーナーか、${org} の管理者であるため、このメールをお送りしています。`,
    personal: {
      warning: "100%に達すると停止し、あなたにお知らせします。上限はエージェントのページで変更できます。",
      exhausted: "月が替わるか、エージェントのページで上限を引き上げるまで応答しません。",
      why: () => "このエージェントはあなたのものであるため、このメールをお送りしています。",
    },
  },
  diskFull: {
    subject: {
      warning: "コンピューターのディスクが85%に達しました",
      last: "コンピューターのディスクがほぼいっぱいです",
    },
    preheader: "誰も使っていないものを消すよう、エージェントに頼んでください。",
    used: (used, size, computer, org) =>
      `${computer}（${org}）で${size}のうち${used}を使用中です。いっぱいになると、エージェントは何も保存できません。`,
    fills: "キャッシュや誰も使っていないファイルを消すよう、エージェントに頼んでください。",
    bigger: (gb) => `別のプランには${gb}のストレージが付いています。`,
    button: "容量を使っているものを見る",
    why: (org) => `${org} のオーナーまたは管理者のため、このメールが届きました。`,
  },
  digest: {
    subject: (n) => (n === 1 ? "承認を待っているリクエストがあります" : `${n}件のリクエストが承認を待っています`),
    preheader: "リクエストは24時間で期限切れになります。判断があるまで何も実行されません。",
    headline: (n) =>
      n === 1 ? "あなたの対応待ちのリクエストがあります" : `${n}件のリクエストがあなたの対応を待っています`,
    body: (n, org) => [
      { b: org },
      n === 1
        ? " で、人にしか承認できない操作をエージェントがリクエストしました。"
        : " で、人にしか承認できない操作をエージェントたちがリクエストしました。",
    ],
    age: (h) => `${h}時間前`,
    more: (k) => `ほか${k}件。`,
    button: (n) => (n === 1 ? "リクエストを確認" : "承認を開く"),
    why: (org) => `${org} でこれらのリクエストを承認できるため、このメールをお送りしています。`,
    personal: {
      body: () => "あなたのエージェントが、あなたの承認が必要な操作をリクエストしました。",
      why: (_org) => `これらのリクエストを承認できるため、このメールをお送りしています。`,
    },
  },
  ready: {
    subject: "エージェントのコンピューターの準備ができました",
    preheader: {
      ai: "次は AI を接続して、エージェントが考えられるようにしましょう。",
      task: "次はエージェントに最初のタスクを渡しましょう。",
      create: "次は最初のエージェントを作成しましょう。",
    },
    headline: "エージェントのコンピューターの準備ができました",
    computer: "エージェントのコンピューター",
    body: (org) => [
      { b: org },
      " のコンピューターは起動済みで設定も完了し、エージェントごとに専用のユーザーがあります。",
    ],
    next: "次のステップ",
    steps: {
      ai: [
        "AI を接続する",
        "Claude や ChatGPT のプラン、ほかの AI のコーディングプラン、または API キーでログインしてください。エージェントはそれを使って考えます。",
      ],
      task: ["最初のタスクを渡す", "#general で @ を付けてエージェントを呼び、してほしいことを伝えてください。"],
      watch: ["作業を見守る", "エージェントのページで「開く」を押すと、そのコンピューターをライブで見られます。"],
      create: ["エージェントを作成する", "最初からこのコンピューターで作業します。"],
    },
    button: { ai: "AI を接続", task: "最初のタスクを渡す", create: "エージェントを作成" },
    why: (org) => `agentes.chat で ${org} のオーナーであるため、このメールをお送りしています。`,
    personal: {
      body: () =>
        "あなたのエージェントのコンピューターは起動済みで設定も完了し、エージェントごとに専用のユーザーがあります。",
      steps: {
        task: ["最初のタスクを渡す", "どれかのエージェントとの会話を開いて、してほしいことを伝えてください。"],
      },
      why: () => "agentes.chat のこのワークスペースはあなたのものであるため、このメールをお送りしています。",
    },
  },
  joinRequest: {
    subject: "ワークスペースへの参加リクエストが届きました",
    preheader: "承認または却下してください。返答するまで何も起こりません。",
    headline: "参加リクエストがあなたの対応を待っています",
    body: (org) => [{ b: org }, " の招待リンクを開いた人が、参加をリクエストしました。"],
    outside: (by) => [{ b: by }, " の外部協力者として参加をリクエストしました。プランの席は使いません。"],
    note: "心当たりのある人だけを承認してください。",
    approve: "承認",
    deny: "却下",
    why: (org) => `${org} のオーナーまたは管理者であるため、このメールをお送りしています。`,
    personal: {
      body: () => "あなたのワークスペースの招待リンクを開いた人が、参加をリクエストしました。",
      why: () => "あなたのワークスペースに参加する人を管理しているため、このメールをお送りしています。",
    },
  },
  joinAnswer: {
    someone: "誰か",
    joined: {
      subject: "参加リクエストが承認されました",
      preheader: "参加が完了しました。ワークスペースを開いて始めましょう。",
      headline: "参加しました",
      body: (who, org, role) => [`${who} がリクエストを承認しました。`, { b: org }, ` に${role}として参加しました。`],
      button: "ワークスペースを開く",
    },
    invited: {
      subject: "参加リクエストが承認されました",
      preheader: "あと一歩です。7日以内に招待を承諾してください。",
      headline: "承認されました。あと一歩です",
      body: (who, org) => [`${who} が `, { b: org }, " への参加リクエストを承認しました。"],
      next: "7日以内に、このメールアドレスで招待を承諾してください。",
      button: "招待を承諾",
    },
    denied: {
      subject: "参加リクエストは承認されませんでした",
      preheader: "ワークスペースのメンバーが確認し、承認しませんでした。",
      headline: "リクエストは承認されませんでした",
      body: (org) => [{ b: org }, " のメンバーがリクエストを確認し、承認しませんでした。"],
      reason: (reason) => [{ b: "メッセージ: " }, `「${reason}」`],
      small: "間違いだと思う場合は、そのワークスペースの人にメールで招待してもらってください。",
    },
    why: (org) =>
      `このアドレスから agentes.chat の ${org} への参加がリクエストされたため、このメールをお送りしています。`,
    personal: {
      joined: { body: (who) => `${who} がリクエストを承認しました。これでワークスペースに参加しています。` },
      invited: { body: (who) => `${who} がワークスペースへの参加リクエストを承認しました。` },
      denied: {
        preheader: "相手が確認し、承認しませんでした。",
        body: () => "リクエストを送った相手が確認し、承認しませんでした。",
        small: "間違いだと思う場合は、その人にメールで招待してもらってください。",
      },
      why: () =>
        "このアドレスから agentes.chat の個人ワークスペースへの参加がリクエストされたため、このメールをお送りしています。",
    },
  },
  joinCode: {
    subject: (code) => `agentes.chat の確認コード: ${code}`,
    preheader: "ページに入力すると参加をリクエストできます。有効期限は10分です。",
    headline: "参加のリクエスト",
    body: (org) => ["このコードをページに入力すると、", { b: org }, " への参加をリクエストできます。"],
    small: "有効期限は10分です。心当たりがない場合は、このメールを無視してください。",
    why: (org) =>
      `agentes.chat の ${org} への参加リクエストでこのアドレスが入力されたため、このメールをお送りしています。`,
    personal: {
      body: () => "このコードをページに入力すると、このワークスペースへの参加をリクエストできます。",
      why: () =>
        "agentes.chat の個人ワークスペースへの参加リクエストでこのアドレスが入力されたため、このメールをお送りしています。",
    },
  },
  deletionCode: {
    subjectWorkspace: (code) => `ワークスペース削除の確認コード: ${code}`,
    subjectAccount: (code) => `アカウント全体の削除の確認コード: ${code}`,
    subjectReset: (code) => `ワークスペースのリセットの確認コード: ${code}`,
    reset: (org) => [
      "このコードを入力すると、ワークスペース ",
      { b: org },
      " がリセットされます。エージェント、会話、ファイル、メモリはすぐに完全に消去され、新しいワークスペースとして始まります。",
    ],
    whyReset: (org) =>
      `このメールは、あなたのアカウントが agentes.chat の ${org} のリセットをリクエストしたため送信されました。`,
    preheader: "agentes.chat に入力して確定してください。有効期限は10分です。",
    headline: { account: "アカウントの削除", workspace: "ワークスペースの削除", reset: "ワークスペースのリセット" },
    workspace: (org) => [
      "このコードを入力すると、ワークスペース ",
      { b: org },
      " が削除されます。すぐに全員に対して閲覧のみになり、7日後に完全に削除されます。",
    ],
    account: (email) => [
      "このコードを入力すると、アカウント ",
      { b: email },
      " 全体が削除されます。ワークスペース1つだけではありません。すぐにすべての端末からログアウトされ、7日後に完全に削除されます。あなただけが参加しているワークスペースも一緒に閉じられます。",
    ],
    whyWorkspace: (org) =>
      `あなたのアカウントから agentes.chat の ${org} の削除がリクエストされたため、このメールをお送りしています。`,
    whyAccount:
      "あなたのアカウントから agentes.chat のアカウント削除がリクエストされたため、このメールをお送りしています。",
    personal: {
      workspace: (org) => [
        "このコードを入力すると、あなたのワークスペース ",
        { b: org },
        " が削除されます。すぐに閲覧のみになり、7日後に完全に削除されます。",
      ],
    },
  },
  signInCode: {
    subject: (code) => `${code} は agentes.chat にログインするためのコードです`,
    preheader: "ログインページに入力してください。有効期限は10分です。",
    headline: "ログインコード",
    body: (email) => ["ログインページでこのコードを入力すると、アカウント ", { b: email }, " にログインできます。"],
    support: (address) => [
      "有効期限は10分です。心当たりがない場合は、コードを誰にも教えず、",
      { mail: address },
      " までご連絡ください。",
    ],
    noSupport:
      "有効期限は10分です。心当たりがない場合は、コードを誰にも教えず、このサーバーの管理者に知らせてください。",
    why: "あなたの agentes.chat アカウントへのログインコードがリクエストされたため、このメールをお送りしています。",
  },
  emailChange: {
    code: {
      subject: (code) => `メールアドレス変更の確認コード: ${code}`,
      preheader: "agentes.chat に入力して確定してください。有効期限は10分です。",
      headline: "メールアドレスの変更",
      body: (email, newEmail) => [
        "このコードを入力すると、アカウント ",
        { b: email },
        " のメールアドレスが ",
        { b: newEmail },
        " に変わります。",
      ],
      why: "あなたのアカウントから agentes.chat のメールアドレス変更がリクエストされたため、このメールをお送りしています。",
    },
    link: {
      subject: "agentes.chat の新しいメールアドレスを確認してください",
      preheader: "クリックすると、これからはこのアドレスでログインします。リンクの有効期限は1時間です。",
      headline: "新しいメールアドレスを確認してください",
      body: "あと一歩です。このアドレスがあなたのものか確認してください。確認後は、このアドレスでアカウントにログインします。",
      button: "新しいメールアドレスを確認",
      small: "リンクの有効期限は1時間です。心当たりがない場合は、このメールを無視してください。",
      why: "agentes.chat のアカウントでこのアドレスを使うリクエストがあったため、このメールをお送りしています。",
    },
    changed: {
      subject: "agentes.chat アカウントのメールアドレスが変更されました",
      preheader: "心当たりがない場合は、7日以内ならこのアドレスに戻せます。",
      headline: "メールアドレスが変更されました",
      body: (email, newEmail) => [
        "アカウント ",
        { b: email },
        " は、これから ",
        { b: newEmail },
        " でログインします。",
      ],
      notYou: "心当たりがない場合は、7日以内にボタンを押してください。",
      button: "自分ではありません",
      why: "このアドレスが agentes.chat アカウントのメールアドレスだったため、このメールをお送りしています。",
    },
  },
  deleting: {
    subject: (day) => `参加中のワークスペースが${day}に削除されます`,
    preheader: "現在は閲覧のみです。それまではオーナーが復元できます。",
    headline: "ワークスペースが削除されます",
    body: (by, org, day, time) => [
      { b: by },
      " がワークスペース ",
      { b: org },
      ` を削除しました。現在は閲覧のみで、${day} ${time}に完全に削除されます。`,
    ],
    button: "ワークスペースを復元",
    member: "間違いの場合は、オーナーに復元を頼んでください。",
    why: (org) => `agentes.chat の ${org} に参加しているため、このメールをお送りしています。`,
    personal: {
      member: "間違いの場合は、削除した人に復元を頼んでください。",
      why: () => "agentes.chat のこのワークスペースに参加しているため、このメールをお送りしています。",
    },
  },
  restored: {
    subject: "参加中のワークスペースが復元されました",
    preheader: "オーナーが復元しました。また使えるようになっています。",
    headline: "ワークスペースが復元されました",
    body: (by, org) => [{ b: by }, " が ", { b: org }, " を復元しました。"],
    button: "ワークスペースを開く",
    why: (org) => `agentes.chat の ${org} に参加しているため、このメールをお送りしています。`,
    personal: {
      why: () => "agentes.chat のこのワークスペースに参加しているため、このメールをお送りしています。",
    },
  },
  appConnected: {
    subject: "agentes.chat のアカウントにアプリが接続されました",
    preheader: "1つのワークスペースで、あなたとしてエージェントのタスクを閲覧・送信できます。",
    headline: "アプリが接続されました",
    body: (app, org) => [{ b: app }, " が ", { b: org }, " のあなたのアカウントにアクセスできるようになりました。"],
    note: "接続した覚えがない場合は、すぐに接続を解除してパスワードを変更してください。",
    button: "接続中のアプリを見る",
    why: (org) => `agentes.chat の ${org} であなたのアカウントにアプリが接続されたため、このメールをお送りしています。`,
    personal: {
      body: (app) => [{ b: app }, " が、個人ワークスペースのあなたのアカウントにアクセスできるようになりました。"],
      why: () =>
        "agentes.chat の個人ワークスペースであなたのアカウントにアプリが接続されたため、このメールをお送りしています。",
    },
  },
  accountDeleting: {
    subject: (day) => `agentes.chat のアカウントは ${day}に削除されます`,
    preheader: "考え直せる期間は7日間です。",
    headline: "アカウントを削除しています",
    body: (email, day, time) => [
      "アカウント ",
      { b: email },
      ` を${day} ${time}に削除します。すべての端末からログアウトされ、戻るまでここであなたに連絡することはできません。`,
    ],
    closes: (_count, names) => [
      "あなただけが参加していたワークスペースは閉じられ、同じ日に削除されます: ",
      ...names,
      "。",
    ],
    undo: "考え直しましたか？その日より前にログインして、「復元」を押してください。",
    button: "ログインして復元",
    why: "このアドレスに agentes.chat のアカウントがあるため、このメールをお送りしています。",
  },
  accountDeleted: {
    subject: "agentes.chat のアカウントが削除されました",
    preheader: "すべての端末からログアウトされ、今後ログインすることはできません。",
    headline: "アカウントが削除されました",
    body: (email) => ["アカウント ", { b: email }, " を削除しました。"],
    closes: (_count, day, names) => [
      `あなただけが参加していたワークスペースは閉じられ、${day}に完全に削除されます: `,
      ...names,
      "。",
    ],
    support: (address) => ["心当たりがない場合は、", { mail: address }, " までご連絡ください。"],
    noSupport: "心当たりがない場合は、このサーバーの管理者に知らせてください。",
    why: "このアドレスで agentes.chat のアカウントが作成されていたため、このメールをお送りしています。",
  },
  autonomy: {
    subject: (day, stalls, noise) => `${day} のエージェント: 停滞 ${stalls} 件、空回り ${noise} 件`,
    preheader: "エージェントが止まった所と、無駄に動いた所を、その前の7日間と比べています。",
    headline: (day) => `${day} の停滞と空回り`,
    body: "このサーバーで稼働中のすべてのワークスペースの、UTC での1日分です。名前と件数のみです。",
    stalls: "停滞",
    noise: "空回り",
    metric: {
      mentionNoRun: "誰も起動しなかったメンション",
      readOnly: "読み取りしかできなかった実行",
      promiseUnkept: "作業を残したまま終了",
      promiseIgnored: "催促後もまだ未完了",
      handoffUnanswered: "30分以内に応答のない引き継ぎ",
      limitStops: "上限で停止",
      personUnanswered: "10分以内に応答のなかった人",
      taskStartFailed: "開始時に失敗したタスク",
      noiseRuns: "無駄な実行",
      quietRuns: "何も言わずに終了",
      ackReplies: "お礼や了解に返信",
      idleWakes: "やることがないのに起動",
      noiseTokens: "そのトークン数",
      noiseCostNanoUsd: "そのコスト",
    },
    average: (average) => `7日間の平均 ${average}`,
    topStalls: "停滞が多い順",
    topNoise: "無駄な実行が多い順（コスト付き）",
    table: (command) => ["表全体: ", command],
    why: "このアドレスがこのサーバーの OPS_REPORT_EMAIL に設定されているため、このメールをお送りしています。",
  },
  accountOpened: {
    subject: (plan) => `あなたの ${plan} アカウントを使える人が増えました`,
    preheader: (plan) => `その利用にはあなたの ${plan} プランとその上限が使われます。`,
    headline: "あなたの AI アカウントを使える人が変更されました",
    body: (by, account, plan) => [
      { b: by },
      ` さんが、あなたの ${plan} アカウント `,
      { b: account },
      ` を使える人を変更しました。その利用にはあなたのプランとその上限が使われます。`,
    ],
    setting: "権限",
    use: "エージェントで使う",
    reply: "全員に応答",
    was: "変更前",
    now: "変更後",
    everyone: "ワークスペースの全員",
    admins: "あなたと管理者",
    onlyYou: "あなただけ",
    agentOwner: "エージェントの所有者だけ",
    button: "AI アカウントを開く",
    why: (org) =>
      `${org} でこの AI アカウントを接続したのがあなたで、ほかの人がそれを使える人を変更したため、このメールをお送りしています。`,
    personal: {
      why: () =>
        "この AI アカウントを接続したのがあなたで、ほかの人がそれを使える人を変更したため、このメールをお送りしています。",
    },
  },
  planOpened: {
    subject: (plan) => `あなたの ${plan} プランで、より多くの人があなたのエージェントと話せるようになりました`,
    preheader: (plan) => `その会話にはあなたの ${plan} プランとその上限が使われます。`,
    headline: "より多くの人があなたのエージェントと話せます",
    body: (by, agent, plan) => [
      { b: by },
      " さんが ",
      { b: agent },
      ` と話せる人を増やしました。その会話にはあなたの ${plan} プランとその上限が使われます。`,
    ],
    was: "変更前",
    now: "変更後",
    everyone: "ワークスペースの全員",
    onlyYou: "あなただけ",
    you: "あなた",
    button: "話せる人を見る",
    why: (org) =>
      `${org} のあなたのエージェントがあなたのプランで考えていて、ほかの人がそのエージェントと話せる人を変更したため、このメールをお送りしています。`,
    personal: {
      why: () =>
        "あなたのエージェントがあなたのプランで考えていて、ほかの人がそのエージェントと話せる人を変更したため、このメールをお送りしています。",
    },
  },
  planWaiting: {
    subject: "チームが待っています",
    preheader: "ワークスペースの準備ができました。開始にはagentes.chatのプランが必要です。",
    headline: "チームが待っています",
    body: (agents, channels, routines) => {
      const a = `エージェント${agents}体`;
      const c = `チャンネル${channels}件`;
      const r = `ルーティン${routines}件`;
      return routines > 0
        ? `${a}、${c}、${r}の準備ができています。開始にはagentes.chatのプランが必要です。`
        : `${a}、${c}の準備ができています。開始にはagentes.chatのプランが必要です。`;
    },
    button: "agentes.chatのプランを見る",
    why: (org) => `agentes.chatで${org}を管理しているため、このメールをお送りしています。`,
    personal: {
      subject: "エージェントが待っています",
      headline: "エージェントが待っています",
      body: (agents, _channels, routines) => {
        const a = `エージェント${agents}体`;
        const r = `ルーティン${routines}件`;
        return `${routines > 0 ? `${a}と${r}` : a}の準備ができています。あとはagentes.chatのプランだけです。`;
      },
      why: () => "agentes.chatのこのワークスペースはあなたのものであるため、このメールをお送りしています。",
    },
    picked: {
      first: {
        subject: "最初のエージェントの準備ができました",
        preheader: "AI がどこから始めるかを見つけました。あとは採用するだけです。",
        headline: "最初のエージェントの準備ができました",
        body: (ai, agent, _feminine, role, today) => [
          `${ai ?? "AI"} がどこから始めるかを見つけました。`,
          { b: agent },
          ...(role ? [`（${role}）`] : []),
          today > 0 ? `が、今日すぐに${today}件の成果を出せます。` : "が待っています。",
          "あとは採用するだけです。",
        ],
        button: "チームを採用する",
        personal: { subject: "最初のエージェントの準備ができました", button: "エージェントを採用する" },
      },
      later: {
        subject: (today) =>
          today > 1
            ? `最初の${today}件の成果がまだ始まっていません`
            : today === 1
              ? "最初の成果がまだ始まっていません"
              : "最初のエージェントがまだ始まっていません",
        preheader: "今日採用すれば、今日から仕事が始まります。",
        headline: (today) =>
          today > 1
            ? `最初の${today}件の成果がまだ始まっていません`
            : today === 1
              ? "最初の成果がまだ始まっていません"
              : "最初のエージェントがまだ始まっていません",
        body: (agent, _feminine, today, org) =>
          today > 0
            ? [{ b: agent }, "が", { b: org }, "で初日に届けるもの："]
            : [{ b: agent }, "は、", { b: org }, "のプランが始まるのを待っています。"],
        button: "チームを採用する",
        personal: {
          body: (agent, _feminine, today) =>
            today > 0 ? [{ b: agent }, "が初日に届けるもの："] : [{ b: agent }, "は、プランが始まるのを待っています。"],
          button: "エージェントを採用する",
        },
      },
    },
  },
  githubLinked: {
    subject: "agentes.chat アカウントに GitHub アカウントが連携されました",
    preheader: "心当たりがなければ、7 日間は連携を解除できます。",
    headline: "GitHub アカウントが連携されました",
    body: (login, day, time) => [
      "GitHub アカウント ",
      { b: login },
      `が ${day} ${time} にあなたのアカウントに連携されました。このアカウントの GitHub 上のコメントで、あなたとしてエージェントが動き出します。`,
    ],
    notYou:
      "心当たりがない場合は、7 日以内にボタンを押してください。GitHub アカウントの連携が解除され、あなたのアカウントのすべてのセッションがサインアウトされます。",
    button: "自分ではありません",
    why: "agentes.chat アカウントに GitHub アカウントが連携されたため、このメールをお送りしています。",
  },
  googleLinked: {
    subject: "agentes.chat アカウントに Google アカウントが連携されました",
    headline: "Google アカウントが連携されました",
    body: (login, day, time) => [
      "Google アカウント ",
      { b: login },
      `が ${day} ${time} にあなたのアカウントに連携されました。Google Meet で Lodi があなたを見分けられるようになります。このアカウントでサインインすることはできません。`,
    ],
    notYou:
      "心当たりがない場合は、7 日以内にボタンを押してください。Google アカウントの連携が解除され、あなたのアカウントのすべてのセッションがサインアウトされます。",
    why: "agentes.chat アカウントに Google アカウントが連携されたため、このメールをお送りしています。",
  },
  surface: {
    linked: {
      subject: (surface) => `${surface} が agentes.chat アカウントに連携されました`,
      preheader: "これからはアシスタントがそちらで返信します。心当たりがなければ連携を解除してください。",
      headline: (surface) => `${surface} が連携されました`,
      body: (surface, display, org) => [
        { b: display },
        `（${surface}）が `,
        { b: org },
        " のアシスタントと話せるようになりました。",
      ],
      notYou:
        "心当たりがありませんか？連携を解除してください。そこからのメッセージはすぐにアカウントに届かなくなります。",
      button: "連携を解除",
      why: (surface) => `${surface} が agentes.chat アカウントに連携されたため、このメールをお送りしています。`,
      picture: "スマートフォンでも話せるアシスタント",
    },
    unlinked: {
      subject: (surface) => `${surface} と agentes.chat アカウントの連携が解除されました`,
      preheader: "相手側の ID が変わりました。ご自身ならもう一度連携してください。",
      headline: (surface) => `${surface} の連携が解除されました`,
      body: (surface, display) => [{ b: display }, `（${surface}）は ID が変わったため連携が解除されました。`],
      next: "ご自身ならもう一度連携してください。",
      button: "もう一度連携",
      why: (surface) => `${surface} が agentes.chat アカウントに連携されていたため、このメールをお送りしています。`,
      picture: "スマートフォンからは外れたアシスタント",
    },
    request: {
      subject: (surface) => `${surface} を agentes.chat アカウントに連携するリクエストが届きました`,
      preheader: "たった今ご自身で依頼した場合にのみ、アプリで確認してください。",
      headline: (surface) => `${surface} をアカウントに連携しますか？`,
      body: (surface, display) => [
        { b: display },
        `（${surface}）が、あなたとしてアシスタントと話せるよう依頼しました。`,
      ],
      onlyYou: (surface) =>
        `ご自身であり、いま ${surface} を開いている場合にのみ確認してください。そちらのチャットに 2 桁の数字が表示されています。アプリでその数字を入力すると連携されます。`,
      button: "アプリを開いて確認",
      small:
        "このリクエストは 10 分間有効で、入力できるのは 1 回だけです。心当たりがなければ、このメールは無視してください。",
      why: (surface) =>
        `${surface} でどなたかが agentes.chat アカウントの連携を依頼したため、このメールをお送りしています。`,
    },
    shared: {
      subject: (surface) => `お使いの ${surface} に別のアカウントが連携されました`,
      preheader: "あなたの連携はこれまでどおり使えます。心当たりがなければ、あなたの連携を解除してください。",
      headline: (surface) => `${surface} に別のアカウントが連携されました`,
      body: (surface, display) => [
        { b: display },
        `（${surface}）はあなたのアシスタントと話せます。たった今、別の agentes.chat アカウントにも連携されました。そこから書く人が、どのアカウントと話すかを選びます。`,
      ],
      notYou:
        "心当たりがありませんか？あなたの連携を解除してください。そこからのメッセージはすぐにアカウントに届かなくなります。",
      button: "自分の連携を解除",
      why: (surface) => `${surface} が agentes.chat アカウントに連携されているため、このメールをお送りしています。`,
    },
    code: {
      headline: "アカウントの作成",
      preheader: "チャットに入力するとアカウントを作成できます。有効期限は10分です。",
      body: (surface, display) => [
        { b: display },
        `（${surface}）が、このアドレスで agentes.chat アカウントの作成を依頼しました。ご本人であれば、そちらのチャットにこのコードを入力してください。`,
      ],
      small: "有効期限は10分です。誰にも教えないでください。心当たりがない場合は、このメールを無視してください。",
      why: (surface) =>
        `${surface} でどなたかが agentes.chat アカウントを作成するためにこのアドレスを入力したため、このメールをお送りしています。`,
    },
    codeAccount: {
      headline: "アカウントの連携",
      preheader: "チャットに入力するとアカウントが連携されます。有効期限は 10 分です。",
      body: (surface, display) => [
        { b: display },
        `（${surface}）が、あなたとしてアシスタントと話せるよう依頼しました。ご自身の場合は、そちらのチャットにこのコードを入力してください。`,
      ],
      small: "有効期限は 10 分です。誰にも教えないでください。心当たりがない場合は、このメールを無視してください。",
      why: (surface) =>
        `${surface} でどなたかが agentes.chat アカウントの連携を依頼したため、このメールをお送りしています。`,
    },
    unavailable: {
      subject: (surface) => `アシスタントはまだ ${surface} であなたと話せません`,
      preheader: "何も連携されていません。ワークスペースの管理者が変更できます。",
      headline: (surface) => `${surface} は連携されませんでした`,
      body: (surface, display) => [
        { b: display },
        `（${surface}）が、あなたとしてアシスタントと話せるよう依頼しました。あなたのワークスペースでは、アシスタントがあなたと話せる設定になっていないため、何も連携されていません。`,
      ],
      askAdmin:
        "使うには、ワークスペースの管理者に、アシスタントがあなたと話せるよう設定してもらってください。そのあと、チャットからもう一度依頼してください。",
      button: "agentes.chat を開く",
      small: "心当たりがなければ、このメールは無視してください。",
      why: (surface) =>
        `${surface} でどなたかが agentes.chat アカウントの連携を依頼したため、このメールをお送りしています。`,
      picture: "まだスマートフォンにいないアシスタント",
    },
  },
  supportReply: {
    subject: "お問い合わせへの回答",
    preheader: "agentes.chat でご依頼いただいた件についてのお知らせです。",
    headline: "お問い合わせへの回答",
    answers: {
      received: "ご依頼を受け取りました。現在確認しています。",
      need_more:
        "対応のために、次のことを知る必要があります。何をしていたか、どうなると思っていたか、実際に何が起きたか。",
      resolved: "ご報告いただいた問題は修正されました。",
      handed_over: "ここからは担当者がご依頼を引き継ぎ、お返事します。",
    },
    from: (host, ai) =>
      host
        ? [
            "この回答は ",
            { nobr: host },
            ai
              ? " の agentes.chat サーバーの管理者に代わり、AI アシスタントが作成しました。"
              : " の agentes.chat サーバーの管理者からお送りしています。",
          ]
        : ai
          ? "この回答は agentes.chat の AI アシスタントが作成しました。"
          : "この回答は agentes.chat からお送りしています。",
    reply: (address) => ["返信する場合は、", { mail: address }, " までご連絡ください。"],
    why: "agentes.chat でお問い合わせいただいたため、このメールをお送りしています。",
  },
};
