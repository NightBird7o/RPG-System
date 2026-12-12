# RPG System — primeira versão online

O `index.html` original continua sendo a ficha local do GitHub Pages. No Railway, o Node serve o portal e a ficha autenticada na mesma origem, evitando cookies de terceiros. Acesse https://rpg-system-production-ee989a0b.up.railway.app/portal.

## Railway
- Node 22+, start `npm start`, porta 8080 (ou PORT do ambiente).
- Configure DATABASE_URL, SESSION_SECRET (>=32 caracteres), DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET, DISCORD_REDIRECT_URI, DISCORD_GUILD_ID, DISCORD_MASTER_ROLE_ID, DISCORD_PLAYER_ROLE_ID. Não coloque segredos no repositório.
- O callback deve ser https://rpg-system-production-ee989a0b.up.railway.app/auth/discord/callback. Escopos identify e guilds.members.read.
- GET /health verifica a conexão com o banco. O servidor cria tabelas de sessões e fichas.

## Validação antes de uso real
1. Login com cada cargo e com conta sem cargo.
2. Crie duas fichas, faça logout, entre novamente e verifique persistência.
3. Jogador não pode abrir ID de outro jogador; mestre pode ler e editar.
4. Troque os cargos no Discord com sessões abertas e confirme que as APIs negam ações indevidas.
5. Teste aprovação, revisão, exportação JSON, importação e impressão em PDF.
6. Teste em iPhone e desktop, incluindo textos longos no PDF.

## Limites
Catálogo inicial de regras 2014, não exaustivo. Sem progressão integral por nível, talentos, subclasses, multiclasses, cálculo completo de espaços de magia ou validação integral das regras. Os campos permanecem editáveis para exceções. Salvamento online é explícito. A ficha local não sincroniza automaticamente: exporte JSON e importe no portal.

Dados de regras adaptados do System Reference Document 5.1, Wizards of the Coast LLC, sob CC BY 4.0: https://creativecommons.org/licenses/by/4.0/ — https://www.dndbeyond.com/srd. Tradução e simplificação próprias.
