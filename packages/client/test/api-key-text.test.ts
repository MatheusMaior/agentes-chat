import { describe, expect, test } from "bun:test";
import { findSecret, looksLikeApiKey, readAfterRemoval, withoutApiKeys, withoutSecret } from "../src/lib/api-key-text";
import { isReservedKeyName, VAULT_KEY_NAME } from "../src/lib/vault";

// Made-up keys with the real shapes (random runs with digits), never real ones. The non-AI ones and Google's are
// joined at run time: secret scanners read a literal of those shapes as a real key.
const ANTHROPIC = "sk-ant-api03-Zq8xW2pL5mN7vR1tY4uI9oP3aS6dF0gH-jK2lZ8xC5vB1nM4qW7eR9tY2uI6oP0aS3dF";
const OPENAI = "sk-proj-4fG7hJ2kL9mN1pQ5rS8tU3vW6xY0zA2bC4dE7fG9hJ1kL3mN5pQ";
const LEGACY = "sk-9aB3cD5eF7gH1iJ3kL5mN7oP9qR1sT3uV5wX7yZ9aB1cD3eF";
const DEEPSEEK = "sk-0c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f";
const GOOGLE = ["AIza", "SyA1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q"].join("");
const OPENROUTER = ["sk", "or", "v1", "0123456789abcdef".repeat(4)].join("-");
const GITHUB = ["ghp", "Fake0Fake1Fake2Fake3Fake4Fake5Fake6F"].join("_");
const GITHUB_PAT = ["github", "pat", "11FAKE0000fake1111fake2", "x".repeat(59)].join("_");
const SLACK = ["xoxb", "000000000000", "0000000000000", "FakeFakeFakeFake"].join("-");
const STRIPE = ["sk", "live", "Fake0fake1fake2fake3fake4"].join("_");
const STRIPE_RK = ["rk", "live", "Fake0fake1fake2fake3fake4"].join("_");
const AWS = ["AKIA", "FAKE0FAKE1FAKE2F"].join("");
const OTHERS: [string, string][] = [
  [["glpat", "Fake0Fake1Fake2Fake3"].join("-"), "GITLAB_TOKEN"],
  [["npm", "Fake0Fake1Fake2Fake3Fake4Fake5Fake6F"].join("_"), "NPM_TOKEN"],
  [["hf", "Fake0Fake1Fake2Fake3Fake4Fake5Fake"].join("_"), "HF_TOKEN"],
  [["SG", "Fake0Fake1Fake2Fake3Fa", "Fake0Fake1Fake2Fake3Fake4Fake5Fake6Fake7Fak"].join("."), "SENDGRID_API_KEY"],
  [["shpat", "fa0e".repeat(8)].join("_"), "SHOPIFY_ACCESS_TOKEN"],
  [["1234567890", `AA${"Fake0".repeat(6)}Fak`].join(":"), "TELEGRAM_BOT_TOKEN"],
  ["postgres://reader:fake-pass-0000@db.acme.test:5432/app?sslmode=require", "DATABASE_URL"],
  ["mongodb+srv://app:fake-pass-0000@cluster0.acme.test/shop", "DATABASE_URL"],
];

describe("looksLikeApiKey", () => {
  test("finds the AI shapes people paste, with the Vault name each gets", () => {
    expect(looksLikeApiKey(`minha chave é ${ANTHROPIC}`)).toEqual({
      key: ANTHROPIC,
      ai: true,
      name: "MY_ANTHROPIC_API_KEY",
    });
    expect(looksLikeApiKey(OPENAI)).toEqual({ key: OPENAI, ai: true, name: "MY_OPENAI_API_KEY" });
    expect(looksLikeApiKey(`usa essa: ${LEGACY}.`)).toEqual({ key: LEGACY, ai: true, name: "MY_OPENAI_API_KEY" });
    expect(looksLikeApiKey(`deepseek ${DEEPSEEK}\nvaleu`)).toEqual({ key: DEEPSEEK, ai: true, name: "" });
    expect(looksLikeApiKey(`https://x.dev/?key=${GOOGLE}`)).toEqual({
      key: GOOGLE,
      ai: true,
      name: "MY_GEMINI_API_KEY",
    });
    expect(looksLikeApiKey(`\`${ANTHROPIC}\``)?.key).toBe(ANTHROPIC);
    expect(looksLikeApiKey(`tenho créditos na openrouter: ${OPENROUTER}`)).toEqual({
      key: OPENROUTER,
      ai: true,
      name: "OPENROUTER_API_KEY",
    });
  });

  test("finds other services' secrets as not an AI key", () => {
    expect(looksLikeApiKey(`o token: ${GITHUB}`)).toEqual({ key: GITHUB, ai: false, name: "GITHUB_TOKEN" });
    expect(looksLikeApiKey(GITHUB_PAT)).toEqual({ key: GITHUB_PAT, ai: false, name: "GITHUB_TOKEN" });
    expect(looksLikeApiKey(`slack ${SLACK}`)).toEqual({ key: SLACK, ai: false, name: "SLACK_TOKEN" });
    expect(looksLikeApiKey(STRIPE)).toEqual({ key: STRIPE, ai: false, name: "STRIPE_SECRET_KEY" });
    expect(looksLikeApiKey(STRIPE_RK)).toEqual({ key: STRIPE_RK, ai: false, name: "STRIPE_RESTRICTED_KEY" });
    expect(looksLikeApiKey(`aws ${AWS}`)).toEqual({ key: AWS, ai: false, name: "AWS_ACCESS_KEY_ID" });
    for (const [key, name] of OTHERS) {
      expect(looksLikeApiKey(`usa (${key}).`)).toEqual({ key, ai: false, name });
      expect(withoutApiKeys(`usa ${key}, por favor`, "•••")).toBe("usa •••, por favor");
    }
  });

  test("every name it offers is one the Vault takes", () => {
    for (const key of [
      ANTHROPIC,
      OPENAI,
      LEGACY,
      GOOGLE,
      OPENROUTER,
      GITHUB,
      SLACK,
      STRIPE,
      STRIPE_RK,
      AWS,
      ...OTHERS.map(([k]) => k),
    ]) {
      const name = looksLikeApiKey(key)?.name ?? "";
      expect(VAULT_KEY_NAME.test(name)).toBe(true);
      expect(isReservedKeyName(name)).toBe(false);
    }
  });

  test("normal text with sk- words, prefixes alone and hyphenated names is not a key", () => {
    for (const text of [
      "o sk-learn resolve isso",
      "as chaves de API do Claude começam com sk-ant-",
      "a branch sk-this-is-a-very-long-branch-name está pronta",
      "task-1234567890123456789012 no Linear",
      "sk-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "AIza curto: AIzaSyA1b2C3",
      "bom dia, @ada",
      "tokens do GitHub começam com ghp_ ou github_pat_",
      "o canal xoxo-pessoal",
      "sk_live_ é a chave de produção do Stripe",
      "AKIAAAAAAAAAAAAAAAAA",
      "my_ghp_variable_name_is_long_enough_here",
      "roda npm_config_registry e npm_lifecycle_event_with_a_long_name",
      "o arquivo SG.relatorio.final e o hf_hub_download",
      "postgres://user:password@db.acme.test/app",
      "postgres://postgres:postgres123@localhost:5432/dev",
      "postgres://reader:fake-pass-0000@db.example.com/app",
      "postgres://reader:<sua-senha-123>@db.acme.test/app",
      ["postgres://reader:$", "{DB_PASSWORD_1}@db.acme.test/app"].join(""),
      "postgres://db.acme.test:5432/app",
      "https://ada:fake-pass-0000@docs.acme.test/guia",
      "a reunião é 1234567890:AA de tarde",
    ]) {
      expect(looksLikeApiKey(text)).toBeNull();
    }
  });
});

describe("withoutApiKeys", () => {
  test("takes the keys out and keeps the rest of the message", () => {
    expect(withoutApiKeys(`minha chave é ${ANTHROPIC} e a outra ${GOOGLE}, conecta?`)).toBe(
      "minha chave é e a outra , conecta?",
    );
    expect(withoutApiKeys(`${OPENAI}\n@ada usa essa`)).toBe("@ada usa essa");
    expect(withoutApiKeys("o sk-learn fica")).toBe("o sk-learn fica");
    expect(withoutApiKeys(`@ada guarda ${GITHUB} e ${STRIPE}`)).toBe("@ada guarda e");
  });

  test("with a mark, each key is put as the mark and nothing else changes", () => {
    expect(withoutApiKeys(`guarda essa ${OPENAI} pra mim`, "•••")).toBe("guarda essa ••• pra mim");
    expect(withoutApiKeys("o sk-learn fica", "•••")).toBe("o sk-learn fica");
  });
});

describe("findSecret", () => {
  test("a password written as text, in Markdown and in the app's languages, is found whole", () => {
    for (const [text, key] of [
      ["2. Sign in as ada@example.com, password: blue-kite-42", "blue-kite-42"],
      ["The password: blue-kite-42.", "blue-kite-42"],
      ["(password: blue-kite-42)", "blue-kite-42"],
      ["{password: blue-kite-42}", "blue-kite-42"],
      ["Passwords: blue-kite-42", "blue-kite-42"],
      ["**Password:** blue-kite-42", "blue-kite-42"],
      ["**Password**: **blue-kite-42**", "blue-kite-42"],
      ["**password: blue-kite-42**", "blue-kite-42"],
      ["Password: *blue-kite-42*", "blue-kite-42"],
      ["Password: `blue-kite-42`", "blue-kite-42"],
      ["password: 'blue kite 42'", "blue kite 42"],
      ["| password | blue-kite-42 |", "blue-kite-42"],
      ["|**Password**|`blue-kite-42`|", "blue-kite-42"],
      ["Password：\nblue-kite-42", "blue-kite-42"],
      ["**Password:**\nblue-kite-42\nThen go on.", "blue-kite-42"],
      ['{"password":"blue-kite-42","user":"ada"}', "blue-kite-42"],
      ["DB_PASSWORD=blue$kite42!", "blue$kite42!"],
      ["password: 90817263", "90817263"],
      ["token: Bearer blue-kite-42", "blue-kite-42"],
      ["password: sunshine", "sunshine"],
      ["password: ADMINPASS", "ADMINPASS"],
      ["password: $ecretPa55", "$ecretPa55"],
      ["password: P@ss(word)1", "P@ss(word)1"],
      ["password: Kite42x;Zq9!", "Kite42x;Zq9!"],
      ["password: Kite42x,Zq9!, then go on", "Kite42x,Zq9!"],
      ["password: blue,kite42", "blue,kite42"],
      ["senha: pipaAzul'42", "pipaAzul'42"],
      ['password: "it"s-blue-42"', 'it"s-blue-42'],
      ["senha: pipa-azul-42", "pipa-azul-42"],
      ["Passwort: blauer-drache", "blauer-drache"],
      ["Mot de passe : cerf-volant-42", "cerf-volant-42"],
      ["contraseña: cometa-azul", "cometa-azul"],
      ["Пароль: змей-42-синий", "змей-42-синий"],
      ["管理员密码：blue-kite-42，然后登录", "blue-kite-42"],
      ["パスワード:blue-kite-42です", "blue-kite-42"],
    ] as const) {
      const found = findSecret(text);
      expect(found).toEqual({ key, ai: false, name: "" });
      if (found) expect(withoutSecret(text, found)).not.toContain(key);
    }
  });

  test("found in every layout people write one in", () => {
    for (const text of [
      // A table's column, whatever its place, and a cell that says whose password it is.
      "| User | Password |\n| --- | --- |\n| ada | blue-kite-42 |",
      "| Loja | Senha da loja | Nota |\n|:--|:-:|--|\n| Um |  | fechada |\n| Dois | `blue-kite-42` | nova |",
      "User | Password\n--- | ---\nada | blue-kite-42",
      "| Password (admin) | blue-kite-42 |",
      "| 1 | **Default password** | **blue-kite-42** |",
      "| ada | password: blue-kite-42 |",
      // Whose it is, or "is", between the name and the value.
      "Senha da loja: blue-kite-42",
      "Senha padrão: blue-kite-42",
      "Password for the store: blue-kite-42",
      "Password for ada@acme.test: blue-kite-42",
      "password (admin): blue-kite-42",
      "The password is blue-kite-42",
      "The password for the store is: **blue-kite-42**.",
      "A senha é blue-kite-42",
      "La contraseña de la tienda es blue-kite-42",
      "Das Passwort für den Laden lautet blue-kite-42",
      "Le mot de passe est blue-kite-42",
      "Mot de passe du magasin : blue-kite-42",
      "La password del negozio è blue-kite-42",
      "Het wachtwoord is blue-kite-42",
      "Hasło do sklepu to blue-kite-42",
      "Пароль от магазина — blue-kite-42",
      "Mağaza şifresi: blue-kite-42",
      "Kata sandi adalah blue-kite-42",
      "密码是 blue-kite-42",
      "パスワード（管理者）は blue-kite-42 です",
      "비밀번호는 blue-kite-42 입니다",
      "senha e token: blue-kite-42",
      // Spaces.
      "password:   blue-kite-42 and go on",
      "Password: \nblue-kite-42",
      "**Password:**  \nblue-kite-42",
      "Password:\r\nblue-kite-42\r\n",
      // The next line, not bare.
      "Password:\n\nblue-kite-42",
      "Password:\n- blue-kite-42",
      "Password:\n> blue-kite-42",
      "Password:\n\n```text\nblue-kite-42\n```",
      "## Password\n\nblue-kite-42",
      "A senha da loja é:\nblue-kite-42",
      "'password' => 'blue-kite-42'",
    ])
      expect([text, findSecret(text)?.key]).toEqual([text, "blue-kite-42"]);
    expect(findSecret("Senha do wi-fi: 90817263")?.key).toBe("90817263");
    expect(findSecret("| Service | API key |\n|--|--|\n| shop | fake0fake1fake2 |")?.key).toBe("fake0fake1fake2");
    expect(findSecret("Passwords:\n- blue-kite-42\n- red-kite-77", { kept: ["blue-kite-42"] })?.key).toBe(
      "red-kite-77",
    );
  });

  test("a password of words alone is found where nothing follows it", () => {
    for (const text of [
      "password: sunshine",
      "Sign in as ada with the password: sunshine.",
      "(password: sunshine)",
      "**password: sunshine**",
      "| ada | password: sunshine |",
      '{"password":"sunshine","user":"ada"}',
      "login(user, password='sunshine')",
    ])
      expect([text, findSecret(text)?.key]).toEqual([text, "sunshine"]);
  });

  test("ordinary sentences, technical notes and tables stop nothing", () => {
    for (const text of [
      "Senha: verificar com o suporte",
      "Password: minimum 8 characters",
      "Password: 8-character minimum",
      "API key: create one in the panel",
      "API key: **Settings** > API keys",
      "When they ask for a password: decline politely.",
      "Password: request it.",
      "Contraseña: consultar con soporte",
      "Passwort: niemals weitergeben",
      "Mot de passe : demander au support",
      "Пароль: спросите у администратора",
      "Hasło: zapytaj administratora",
      "Şifre: yöneticiye sorun",
      "Kata sandi: tanyakan kepada admin",
      "A senha é obrigatória",
      "The password is 12-characters long.",
      "The token is base64-encoded.",
      "Password manager: 1Password",
      "Token limit: 200000",
      "token: 1,000,000 per day",
      "API key region: us-east-1",
      "token: string",
      "password: required",
      "password: optional",
      "senha: obrigatória",
      "token = response.token",
      "token = access_token",
      "{ user, password: newPassword }",
      "password: password",
      "password: docs/passwords.md",
      "token: /oauth2/token",
      "password: ada@acme.test",
      "Password:\n2026-01-31",
      "Password:\n\n![the page](page-2026.png)",
      "password: sua-senha-aqui",
      "password: tu-contraseña",
      '{"password":"is too short"}',
      'password: "must have at least 8 characters"',
      "| Field | Type |\n|--|--|\n| password | varchar(255) |\n| token | string |",
      "| Token | Size |\n|--|--|\n| title-2 | 20 |",
      "| Model | Tokens |\n|--|--|\n| fast-one | 128000 |",
      "| Password | Workspace2 |\n|--|--|\n| see the Vault | acme |",
    ])
      expect([text, findSecret(text)]).toEqual([text, null]);
  });

  test("a big text is read at once, whatever it repeats", () => {
    // A pattern that goes back over the same run takes many seconds here, past the test's own limit.
    for (const text of [
      `senha${" ".repeat(200_000)}x`,
      `password: A(${".0(".repeat(60_000)}!-)x!`,
      `| senha${" ".repeat(200_000)}x |`,
      "senha da loja ".repeat(15_000),
      `password: ${".,".repeat(1900)}a on `.repeat(50),
      "| ada | ask the admin |\n".repeat(8_000),
    ])
      expect(findSecret(text) === null).toBe(true);
  });

  test("a placeholder, a variable, code, a link or plain words is no password", () => {
    for (const text of [
      "password: <your password>",
      "password: YOUR_PASSWORD",
      "password: PASSWORD",
      "API_KEY=$API_KEY",
      "password: $dbPassword",
      "set PASSWORD=%DB_PASSWORD%",
      ["token: $", "{TOKEN}"].join(""),
      "token = get_token()",
      'token = getenv("TOKEN")',
      'token = getenv("TOKEN", "none")',
      'token = data["token"].strip();',
      "token: `gh auth token`",
      "token: {{token}}",
      "password: ********",
      "password: DB_PASSWORD",
      "api key: https://docs.acme.test/keys",
      "Password:\n\nAsk the administrator.",
      "Password:\nOverview",
      "| User | Password | Workspace |\n| --- | --- | --- |",
      '{"password":"","user":"ada-lovelace"}',
      "パスワード：管理者に確認してください",
      "Never write a password here, ask for it.",
      "the tokens: hundreds of them",
    ])
      expect([text, findSecret(text)]).toEqual([text, null]);
  });

  test("a key of a known shape comes first, with its Vault name", () => {
    expect(findSecret(`password: blue-kite-42, token: ${GITHUB}`)).toEqual({
      key: GITHUB,
      ai: false,
      name: "GITHUB_TOKEN",
    });
  });

  test("one the saved text already has is passed over, a new one beside it isn't", () => {
    const saved = `password: blue-kite-42\ntoken: ${GITHUB}`;
    expect(findSecret(`${saved}\nMore steps.`, { saved })).toBeNull();
    expect(findSecret(`${saved}\npassword: red-kite-77`, { saved })?.key).toBe("red-kite-77");
    // The word after a saved one isn't a value of its own.
    expect(findSecret(`${saved}\nAlso: password:blue-kite-42 together`, { saved })).toBeNull();
  });

  test("a new password that is only part of the saved words is asked about", () => {
    for (const [saved, key] of [
      ["Sign in at https://bluekite.example.com", "bluekite"],
      ["Say welcome.", "welcome"],
      ["password: blue-kite-42", "blue-kite-4"],
    ] as const)
      expect(findSecret(`${saved}\npassword: ${key}`, { saved })?.key).toBe(key);
  });

  test("one kept as written is passed over, not the next", () => {
    const text = "token: refresh\npassword: blue-kite-42";
    expect(findSecret(text)?.key).toBe("refresh");
    expect(findSecret(text, { kept: ["refresh"] })?.key).toBe("blue-kite-42");
    expect(findSecret(text, { kept: ["refresh", "blue-kite-42"] })).toBeNull();
  });

  test("a password told to the model is found in what it wrote, named or not", () => {
    const told = "Sign in with **Password:** blue-kite-42";
    expect(findSecret("Sign in; the password is blue-kite-42.", { told })?.key).toBe("blue-kite-42");
    expect(findSecret("Sign in with the Vault's password.", { told })).toBeNull();
  });
});

describe("withoutSecret", () => {
  const removed = (text: string) => {
    const found = findSecret(text);
    if (!found) throw new Error(`not found: ${text}`);
    return withoutSecret(text, found);
  };

  test("takes it out everywhere and leaves the rest as it was", () => {
    expect(removed("1. Open it\n   - password: blue-kite-42 before anything\n   - again, blue-kite-42  \n")).toBe(
      "1. Open it\n   - password:  before anything\n   - again,   \n",
    );
  });

  test("out of a link too, with no space put in it", () => {
    expect(removed("password: kite42blue\nhttps://ada:kite42blue@db.test")).toBe("password: \nhttps://ada:@db.test");
  });

  test("never out of a longer word", () => {
    expect(removed("Password: kite42\nOpen kite42s, list the kite42-ids.")).toBe(
      "Password: \nOpen kite42s, list the kite42-ids.",
    );
  });

  test("a word goes only where it is written as the password, a key of a known shape from everywhere", () => {
    expect(removed("Say welcome.\npassword: welcome\n| ada | password: welcome |\nThen welcome them.")).toBe(
      "Say welcome.\npassword: \n| ada | password:  |\nThen welcome them.",
    );
    expect(removed(`token: ${GITHUB}\nRun it with ${GITHUB} set.`)).toBe("token: \nRun it with  set.");
  });

  test("nothing around it is asked about next", () => {
    const next = (text: string) => {
      const found = findSecret(text);
      if (!found) throw new Error(`not found: ${text}`);
      return findSecret(withoutSecret(text, found), { kept: readAfterRemoval(text, found) });
    };
    for (const value of ["kite42blue", '"kite42blue"', "'kite42blue'", "`kite42blue`", "**kite42blue**"])
      for (const name of [
        "password:",
        "password: ",
        "DB_PASSWORD=",
        "**Password:**",
        "**Password:** ",
        "token: Bearer ",
        "密码：",
      ])
        for (const after of [
          " before continuing",
          " ./deploy.sh",
          " step2next",
          "\nstep2next",
          "\n\n- step2next",
          "\nContinue",
          ", before",
          "** before",
        ])
          expect([name + value + after, next(name + value + after)]).toEqual([name + value + after, null]);
    expect(next("Password:\nkite42blue\nstep2next")).toBeNull();
    expect(next("|password|kite42blue|step2next|")).toBeNull();
    expect(next('{"password":"kite42blue","user":"ada-lovelace"}')).toBeNull();
    // One written with its own name still is.
    expect(next("password: kite42blue\npassword: red-kite-77")?.key).toBe("red-kite-77");
  });
});
