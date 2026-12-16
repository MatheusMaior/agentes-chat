---
name: create-agent-package
description: "Use para criar, revisar ou corrigir um pacote .agentes com agentes, skills, wiki, quadro, rotinas, solicitações de MCP e plugins para o Lodi."
---

Defina a função e as entregas de cada agente com a pessoa. Confirme o fuso das rotinas e quem precisa de cada app. Use apenas arquivos fornecidos ou criados para esta equipe.

## Comece pelo manifest.json

Crie uma pasta vazia chamada team e salve manifest.json em UTF-8. Use version 1, um name e de 1 a 20 agentes com name, handle e instructions. Cada handle deve ser único, ter de 2 a 32 letras minúsculas sem acento, números, hífens ou sublinhados e começar por letra ou número.

## Inclua skills, wiki, quadro e rotinas

O exemplo na skill mostra os campos opcionais. Retire o que a pessoa não pediu. Use até 40 skills, 100 páginas wiki, 40 colunas, 100 tarefas e 20 rotinas. Os valores de stage são todo, in_progress, in_review, done e canceled. Use HH:mm e fuso IANA. Omita weekdays para rodar todo dia.

Liste cada skill em skills e nos agentes que vão usá-la. O nome em skills/brief/SKILL.md precisa ser brief. Guarde os anexos ao lado dele. Crie wiki/studio.md com o texto da página. O campo folder indica onde ela aparece na wiki.

`manifest.json`

```json
{
  "version": 1,
  "name": "Studio",
  "agents": [
    {
      "name": "Luma",
      "handle": "luma",
      "instructions": "Leia a pauta e escreva uma lista de cenas para o vídeo.",
      "role": "Video",
      "appearance": {
        "color": "teal",
        "eyes": "happy",
        "accessory": "headphones"
      },
      "skills": [
        "brief"
      ]
    }
  ],
  "skills": [
    "brief"
  ],
  "wiki": [
    {
      "title": "Studio",
      "path": "wiki/studio.md",
      "folder": "Studio/Video"
    }
  ],
  "board": {
    "name": "Studio",
    "columns": [
      {
        "name": "Brief",
        "stage": "todo"
      }
    ],
    "tasks": [
      {
        "title": "Video",
        "column": "Brief",
        "agent": "luma"
      }
    ]
  },
  "routines": [
    {
      "name": "Studio",
      "agent": "luma",
      "prompt": "Leia a pauta e escreva uma lista de cenas para o vídeo.",
      "time": "09:00",
      "timezone": "America/Sao_Paulo",
      "weekdays": [
        "MO"
      ]
    }
  ],
  "mcps": [
    {
      "connector": "notion",
      "agents": [
        "luma"
      ],
      "why": "Consultar as pautas aprovadas antes de escrever o roteiro."
    }
  ],
  "plugins": [
    {
      "plugin": "heygen",
      "agent": "luma",
      "why": "Transformar os roteiros aprovados em vídeos com avatar."
    }
  ]
}
```

`skills/brief/SKILL.md`

```markdown
---
name: brief
description: "Consultar as pautas aprovadas antes de escrever o roteiro."
---
Leia a pauta e escreva uma lista de cenas para o vídeo.
```

## Peça conexões MCP

Em mcps, peça até 10 conexões. Informe agents com os handles e why com o motivo. Use connector com o ID do catálogo ou url com um endereço HTTPS público sem parâmetros. Nunca inclua chaves, tokens, senhas, cabeçalhos ou comandos.

## Peça plugins

Em plugins, peça até 10, cada um para um agente. Informe plugin com o ID (heygen, whatsapp, x-api, telegram, app-store-connect ou google-play), agent com o handle e why com o motivo. Nunca inclua chaves, contas, números de telefone ou comandos.

## Compacte e envie ao Lodi

Confira os nomes únicos, a coluna de cada tarefa, os agentes citados e todos os caminhos. Exclua arquivos ocultos, links simbólicos e arquivos fora da lista. Limite de 3.000 arquivos e 256 MiB antes e depois da compactação.

Use run_code ou um compactador disponível para criar um ZIP com manifest.json na raiz. Use o sufixo .agentes, reabra e teste o ZIP e confira o JSON. Entregue pelo upload_file ou anexe o pacote. Sem ferramenta para gerar arquivos, entregue os conteúdos e os passos para compactar. Avise que a pessoa confirma no Lodi e depois autoriza cada app.
