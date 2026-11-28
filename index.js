
require("dotenv").config();

const {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  Events
} = require("discord.js");

const express = require("express");
const Database = require("better-sqlite3");
const crypto = require("crypto");
const path = require("path");

// ======================================
// CONFIGURAÇÕES
// ======================================

const required = [
  "DISCORD_TOKEN",
  "CLIENT_ID",
  "GUILD_ID",
  "STAFF_CHANNEL_ID",
  "STAFF_ROLE_ID",
  "APPROVED_ROLE_ID",
  "API_SECRET"
];

for (const key of required) {
  if (!process.env[key]) {
    throw new Error(`Configuração ausente no .env: ${key}`);
  }
}

const CONFIG = {
  token: process.env.DISCORD_TOKEN,
  clientId: process.env.CLIENT_ID,
  guildId: process.env.GUILD_ID,
  staffChannel: process.env.STAFF_CHANNEL_ID,
  staffRole: process.env.STAFF_ROLE_ID,
  approvedRole: process.env.APPROVED_ROLE_ID,
  port: Number(process.env.PORT || 3000),
  apiSecret: process.env.API_SECRET
};

// ======================================
// LIBERAÇÕES DO MTA
// ======================================

const fs = require("fs");

const databaseDir = path.join(__dirname, "database");

fs.mkdirSync(databaseDir, { recursive: true });

const db = new Database(
  path.join(databaseDir, "lisboa.sqlite")
);

db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS mta_releases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    discord_id TEXT,
    discord_name TEXT,
    mta_code_hash TEXT NOT NULL UNIQUE,
    mta_account TEXT NOT NULL,
    status TEXT DEFAULT 'waiting_discord',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    reviewed_by TEXT,
    approved_at TEXT
  );
`);

// ======================================
// BANCO DE DADOS
// ======================================


db.exec(`
  CREATE TABLE IF NOT EXISTS applications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    discord_id TEXT NOT NULL,
    discord_name TEXT NOT NULL,
    character_name TEXT NOT NULL,
    age TEXT NOT NULL,
    experience TEXT NOT NULL,
    story TEXT NOT NULL,
    status TEXT DEFAULT 'pending',
    code_hash TEXT,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    reviewed_by TEXT,
    redeemed_at TEXT,
    mta_account TEXT
  );
`);
// ======================================
// CONSULTAS DAS LIBERAÇÕES MTA
// ======================================

const createMtaRelease = db.prepare(`
  INSERT INTO mta_releases (
    mta_code_hash,
    mta_account
  )
  VALUES (?, ?)
`);

const findMtaReleaseByCode = db.prepare(`
  SELECT * FROM mta_releases
  WHERE mta_code_hash = ?
`);

const findMtaReleaseById = db.prepare(`
  SELECT * FROM mta_releases
  WHERE id = ?
`);

const linkMtaReleaseToDiscord = db.prepare(`
  UPDATE mta_releases
  SET discord_id = ?,
      discord_name = ?,
      status = 'pending'
  WHERE id = ?
    AND status = 'waiting_discord'
`);

const findPendingMtaReleases = db.prepare(`
  SELECT * FROM mta_releases
  WHERE status = 'pending'
  ORDER BY id DESC
`);

const insertApplication = db.prepare(`
  INSERT INTO applications
  (discord_id, discord_name, character_name, age, experience, story)
  VALUES (?, ?, ?, ?, ?, ?)
`);

const findPending = db.prepare(`
  SELECT * FROM applications
  WHERE discord_id = ? AND status = 'pending'
`);

const findApplication = db.prepare(`
  SELECT * FROM applications WHERE id = ?
`);

const latestApplication = db.prepare(`
  SELECT * FROM applications
  WHERE discord_id = ?
  ORDER BY id DESC LIMIT 1
`);

// ======================================
// DISCORD
// ======================================

const client = new Client({
  intents: [GatewayIntentBits.Guilds]
});

async function isStaff(interaction) {
  if (!interaction.guild) return false;

  const member = await interaction.guild.members.fetch(
    interaction.user.id
  );

  return member.roles.cache.has(CONFIG.staffRole);
}

// ======================================
// COMANDOS
// ======================================

const commands = [
  new SlashCommandBuilder()
    .setName("painel")
    .setDescription("Publicar o painel de whitelist"),

  new SlashCommandBuilder()
    .setName("pendentes")
    .setDescription("Consultar candidaturas pendentes"),

  new SlashCommandBuilder()
    .setName("status")
    .setDescription("Consultar sua whitelist")
].map(command => command.toJSON());

async function registerCommands() {
  const rest = new REST({ version: "10" })
    .setToken(CONFIG.token);

  await rest.put(
    Routes.applicationGuildCommands(
      CONFIG.clientId,
      CONFIG.guildId
    ),
    { body: commands }
  );

  console.log("Comandos da whitelist registrados!");
}

// ======================================
// PAINEL DE WHITELIST
// ======================================

function createPanel() {
  const embed = new EmbedBuilder()
    .setColor(0x8B5CF6)
    .setTitle("🇧🇷 LISBOA ROLEPLAY")
    .setDescription(
      "**BEM-VINDO À LISBOA ROLEPLAY!**\n\n" +
      "Para jogar em nossa cidade, você precisa realizar sua liberação.\n\n" +
      "🎮 Entre no MTA e obtenha seu código único.\n" +
      "🔐 Clique no botão abaixo e informe seu código.\n" +
      "👮 Aguarde a aprovação da nossa equipe.\n\n" +
      "**LISBOA ROLEPLAY — SUA HISTÓRIA COMEÇA AQUI!**"
    )
    .setFooter({
      text: "Lisboa Roleplay • Sistema Oficial de Liberação"
    });

  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("mta:release")
      .setLabel("LIBERAR")
      .setEmoji("🇧🇷")
      .setStyle(ButtonStyle.Success)
  );

  return { embeds: [embed], components: [row] };
}

// ======================================
// FORMULÁRIO
// ======================================

function createReleaseModal() {
  const modal = new ModalBuilder()
    .setCustomId("mta:release:form")
    .setTitle("Lisboa Roleplay • Liberação");

  const code = new TextInputBuilder()
    .setCustomId("release_code")
    .setLabel("Código recebido dentro do MTA")
    .setPlaceholder("Exemplo: A1B2C3D4E5F6")
    .setStyle(TextInputStyle.Short)
    .setRequired(true)
    .setMinLength(12)
    .setMaxLength(12);

  modal.addComponents(
    new ActionRowBuilder().addComponents(code)
  );

  return modal;
}

// ======================================
// CÓDIGO DE LIBERAÇÃO
// ======================================

function generateCode() {
  return crypto.randomBytes(6).toString("hex").toUpperCase();
}

function hashCode(code) {
  return crypto
    .createHash("sha256")
    .update(code)
    .digest("hex");
}

// ======================================
// ENVIAR LIBERAÇÃO MTA PARA STAFF
// ======================================

async function sendMtaReleaseToStaff(release) {
  const channel = await client.channels.fetch(CONFIG.staffChannel);

  if (!channel || !channel.isTextBased()) {
    throw new Error("Canal da staff não encontrado.");
  }

  const embed = new EmbedBuilder()
    .setColor(0x8B5CF6)
    .setTitle("🎮 NOVA SOLICITAÇÃO DE LIBERAÇÃO")
    .setDescription("Um jogador solicitou liberação para entrar na cidade.")
    .addFields(
      {
        name: "👤 Discord",
        value: `<@${release.discord_id}>`,
        inline: true
      },
      {
        name: "🎮 Conta MTA",
        value: release.mta_account,
        inline: true
      },
      {
        name: "🆔 Solicitação",
        value: `#${release.id}`,
        inline: true
      }
    )
    .setFooter({
      text: "Lisboa Roleplay • Aguardando aprovação"
    })
    .setTimestamp();

  const buttons = new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(`mta:approve:${release.id}`)
      .setLabel("APROVAR")
      .setEmoji("✅")
      .setStyle(ButtonStyle.Success),

    new ButtonBuilder()
      .setCustomId(`mta:reject:${release.id}`)
      .setLabel("REPROVAR")
      .setEmoji("❌")
      .setStyle(ButtonStyle.Danger)
  );

  await channel.send({
    embeds: [embed],
    components: [buttons]
  });
}

// ======================================
// INTERAÇÕES
// ======================================

client.on(Events.InteractionCreate, async interaction => {
  try {

    // COMANDOS
    if (interaction.isChatInputCommand()) {

      if (interaction.commandName === "painel") {
        if (!await isStaff(interaction)) {
          return interaction.reply({
            content: "❌ Você não tem permissão.",
            ephemeral: true
          });
        }

        await interaction.channel.send(createPanel());

        return interaction.reply({
          content: "✅ Painel publicado com sucesso!",
          ephemeral: true
        });
      }

      if (interaction.commandName === "pendentes") {
        if (!await isStaff(interaction)) {
          return interaction.reply({
            content: "❌ Você não tem permissão.",
            ephemeral: true
          });
        }

        const pending = db.prepare(`
          SELECT * FROM applications
          WHERE status = 'pending'
          ORDER BY id DESC LIMIT 10
        `).all();

        const description = pending.length
          ? pending.map(a =>
              `**#${a.id}** — ${a.character_name} (<@${a.discord_id}>)`
            ).join("\n")
          : "Nenhuma candidatura pendente.";

        const embed = new EmbedBuilder()
          .setColor(0x8B5CF6)
          .setTitle("📋 Whitelist Pendentes")
          .setDescription(description);

        return interaction.reply({
          embeds: [embed],
          ephemeral: true
        });
      }

      if (interaction.commandName === "status") {
        const application = latestApplication.get(
          interaction.user.id
        );

        if (!application) {
          return interaction.reply({
            content: "Você ainda não enviou uma whitelist.",
            ephemeral: true
          });
        }

        const status = {
          pending: "⏳ Em análise",
          approved: "✅ Aprovada",
          rejected: "❌ Reprovada"
        };

        return interaction.reply({
          content:
            `Sua candidatura **#${application.id}** está: ` +
            `${status[application.status] || application.status}.`,
          ephemeral: true
        });
      }
    }

    // BOTÃO INICIAR
    if (interaction.isButton()) {

      if (interaction.customId === "mta:release") {
  return interaction.showModal(createReleaseModal());
}
        if (pending) {
          return interaction.reply({
            content: "Você já possui uma candidatura em análise.",
            ephemeral: true
          });
        }

        return interaction.showModal(createModal());
      }

      // APROVAR / REPROVAR LIBERAÇÃO MTA
      if (
        interaction.customId.startsWith("mta:approve:") ||
        interaction.customId.startsWith("mta:reject:")
      ) {
        if (!await isStaff(interaction)) {
          return interaction.reply({
            content: "❌ Você não tem permissão para analisar.",
            ephemeral: true
          });
        }

        const [, action, id] = interaction.customId.split(":");
        const release = findMtaReleaseById.get(Number(id));

        if (!release || release.status !== "pending") {
          return interaction.reply({
            content: "❌ Esta solicitação já foi analisada ou não existe.",
            ephemeral: true
          });
        }

        const newStatus = action === "approve" ? "approved" : "rejected";

        const result = db.prepare(`
          UPDATE mta_releases
          SET status = ?,
              reviewed_by = ?,
              approved_at = CASE
                WHEN ? = 'approved' THEN CURRENT_TIMESTAMP
                ELSE NULL
              END
          WHERE id = ? AND status = 'pending'
        `).run(newStatus, interaction.user.id, newStatus, release.id);

        if (result.changes !== 1) {
          return interaction.reply({
            content: "❌ Esta solicitação já foi analisada.",
            ephemeral: true
          });
        }

        const updatedEmbed = EmbedBuilder.from(
          interaction.message.embeds[0]
        )
          .setColor(action === "approve" ? 0x22C55E : 0xEF4444)
          .setFooter({
            text: `${action === "approve" ? "Aprovado" : "Reprovado"} por ${interaction.user.tag}`
          });

        await interaction.deferUpdate();

        await interaction.message.edit({
          embeds: [updatedEmbed],
          components: []
        });

        return interaction.followUp({
          content: action === "approve"
            ? "✅ Liberação aprovada! O MTA poderá confirmar a aprovação."
            : "❌ Liberação reprovada.",
          ephemeral: true
        });
      }

      // APROVAR / REPROVAR
      if (
        interaction.customId.startsWith("wl:approve:") ||
        interaction.customId.startsWith("wl:reject:")
      ) {
        if (!await isStaff(interaction)) {
          return interaction.reply({
            content: "❌ Você não tem permissão para analisar.",
            ephemeral: true
          });
        }

        const [prefix, action, id] =
          interaction.customId.split(":");

        const application = findApplication.get(Number(id));

        if (!application || application.status !== "pending") {
          return interaction.reply({
            content: "Esta candidatura já foi analisada ou não existe.",
            ephemeral: true
          });
        }

        const guild = interaction.guild;

        const member = await guild.members.fetch(
          application.discord_id
        ).catch(() => null);

        if (action === "approve") {

          if (!member) {
            return interaction.reply({
              content: "O jogador precisa estar no servidor para receber o cargo.",
              ephemeral: true
            });
          }

          const code = generateCode();
          const codeHash = hashCode(code);

          db.prepare(`
            UPDATE applications
            SET status = 'approved',
                code_hash = ?,
                reviewed_by = ?
            WHERE id = ? AND status = 'pending'
          `).run(codeHash, interaction.user.id, application.id);

          const role = guild.roles.cache.get(
            CONFIG.approvedRole
          );

          if (!role) {
            return interaction.reply({
              content: "Cargo de aprovado não encontrado. Confira o .env.",
              ephemeral: true
            });
          }

          await member.roles.add(role);

          const updatedEmbed = EmbedBuilder.from(
            interaction.message.embeds[0]
          )
            .setColor(0x22C55E)
            .setFooter({
              text: `Aprovado por ${interaction.user.tag}`
            });

          await interaction.deferUpdate();

          await interaction.message.edit({
            embeds: [updatedEmbed],
            components: []
          });

          let dmSent = true;

          try {
            await member.send({
              embeds: [
                new EmbedBuilder()
                  .setColor(0x22C55E)
                  .setTitle("🎉 WHITELIST APROVADA!")
                  .setDescription(
                    "Parabéns! Você foi aprovado na Lisboa Roleplay.\n\n" +
                    "**Seu código de liberação:**\n" +
                    `\`${code}\`\n\n` +
                    "Guarde esse código. Ele será utilizado para validar sua entrada no MTA."
                  )
                  .setFooter({
                    text: "Lisboa Roleplay • Oficial"
                  })
              ]
            });
          } catch {
            dmSent = false;
          }

          return interaction.followUp({
            content: dmSent
              ? `✅ Jogador aprovado! Código enviado por mensagem privada.`
              : `✅ Jogador aprovado, mas não consegui enviar a DM. Código para entregar ao jogador: \`${code}\``,
            ephemeral: true
          });
        }

        if (action === "reject") {

          db.prepare(`
            UPDATE applications
            SET status = 'rejected',
                reviewed_by = ?
            WHERE id = ? AND status = 'pending'
          `).run(interaction.user.id, application.id);

          const updatedEmbed = EmbedBuilder.from(
            interaction.message.embeds[0]
          )
            .setColor(0xEF4444)
            .setFooter({
              text: `Reprovado por ${interaction.user.tag}`
            });

          await interaction.deferUpdate();

          await interaction.message.edit({
            embeds: [updatedEmbed],
            components: []
          });

          if (member) {
            await member.send(
              "❌ Sua whitelist na Lisboa Roleplay foi reprovada. Você poderá consultar a equipe sobre uma nova tentativa."
            ).catch(() => {});
          }

          return interaction.followUp({
            content: "❌ Candidatura reprovada.",
            ephemeral: true
          });
        }
      }
    }

    // ENVIO DO FORMULÁRIO
    if (interaction.isModalSubmit()) {

      if (interaction.customId === "mta:release:form") {
// ======================================
// RECEBER CÓDIGO DE LIBERAÇÃO DO MTA
// ======================================

if (interaction.customId === "mta:release:form") {
  await interaction.deferReply({ ephemeral: true });

  const code = interaction.fields
    .getTextInputValue("release_code")
    .trim()
    .toUpperCase();

  if (!/^[A-F0-9]{12}$/.test(code)) {
    return interaction.editReply(
      "❌ Código inválido. Confira o código recebido no MTA."
    );
  }

  const release = findMtaReleaseByCode.get(hashCode(code));

  if (!release || release.status !== "waiting_discord") {
    return interaction.editReply(
      "❌ Código não encontrado, já utilizado ou já enviado."
    );
  }

  const linked = linkMtaReleaseToDiscord.run(
    interaction.user.id,
    interaction.user.tag,
    release.id
  );

  if (linked.changes !== 1) {
    return interaction.editReply(
      "❌ Esse código já foi utilizado em uma solicitação."
    );
  }

  const updatedRelease = findMtaReleaseById.get(release.id);

  try {
    await sendMtaReleaseToStaff(updatedRelease);
  } catch (error) {
    db.prepare(`
      UPDATE mta_releases
      SET discord_id = NULL,
          discord_name = NULL,
          status = 'waiting_discord'
      WHERE id = ? AND status = 'pending'
    `).run(release.id);

    throw error;
  }

  return interaction.editReply(
    "✅ Código recebido! Sua solicitação foi enviada para a equipe. Aguarde a aprovação da staff."
  );
}

        const pending = findPending.get(interaction.user.id);

        if (pending) {
          return interaction.reply({
            content: "Você já possui uma candidatura pendente.",
            ephemeral: true
          });
        }

        await interaction.deferReply({
          ephemeral: true
        });

        const character = interaction.fields.getTextInputValue("character").trim();
        const age = interaction.fields.getTextInputValue("age").trim();
        const experience = interaction.fields.getTextInputValue("experience").trim();
        const story = interaction.fields.getTextInputValue("story").trim();

        if (!character || !age || !experience || !story) {
          return interaction.editReply(
            "❌ Preencha todos os campos."
          );
        }

        if (!/^\d{1,3}$/.test(age)) {
          return interaction.editReply(
            "❌ Informe uma idade válida para o personagem."
          );
        }

        const result = insertApplication.run(
          interaction.user.id,
          interaction.user.tag,
          character,
          age,
          experience,
          story
        );

        const application = findApplication.get(
          Number(result.lastInsertRowid)
        );

        try {
          await sendToStaff(application);
        } catch (error) {
          db.prepare(`
            DELETE FROM applications WHERE id = ?
          `).run(application.id);

          throw error;
        }

        return interaction.editReply(
          "✅ Sua whitelist foi enviada para análise da equipe Lisboa Roleplay!"
        );
      }
    }

  } catch (error) {
    console.error("Erro na interação:", error);

    const message = "❌ Ocorreu um erro. Avise a administração.";

    if (interaction.deferred || interaction.replied) {
      await interaction.followUp({
        content: message,
        ephemeral: true
      }).catch(() => {});
    } else {
      await interaction.reply({
        content: message,
        ephemeral: true
      }).catch(() => {});
    }
  }
});

// ======================================
// API DE INTEGRAÇÃO COM MTA
// ======================================

const app = express();

app.use(express.json({ limit: "10kb" }));

function safeCompare(a, b) {
  const first = Buffer.from(String(a));
  const second = Buffer.from(String(b));

  return first.length === second.length &&
    crypto.timingSafeEqual(first, second);
}

app.get("/health", (req, res) => {
  res.json({
    server: "Lisboa Roleplay",
    api: "online",
    bot: client.isReady()
  });
});

// O MTA enviará o código e a conta do jogador.
app.post("/api/mta/validate", (req, res) => {

  const secret = req.get("x-api-secret");

  if (!secret || !safeCompare(secret, CONFIG.apiSecret)) {
    return res.status(401).json({
      success: false,
      message: "Acesso não autorizado."
    });
  }

  const code = String(req.body.code || "")
    .trim()
    .toUpperCase();

  const accountName = String(req.body.accountName || "")
    .trim();

  if (!/^[A-F0-9]{12}$/.test(code) ||
      !accountName ||
      accountName.length > 64) {
    return res.status(400).json({
      success: false,
      message: "Dados inválidos."
    });
  }

  const application = db.prepare(`
    SELECT * FROM applications
    WHERE code_hash = ?
      AND status = 'approved'
      AND redeemed_at IS NULL
  `).get(hashCode(code));

  if (!application) {
    return res.status(403).json({
      success: false,
      message: "Código inválido ou já utilizado."
    });
  }

  const result = db.prepare(`
    UPDATE applications
    SET redeemed_at = CURRENT_TIMESTAMP,
        mta_account = ?
    WHERE id = ?
      AND redeemed_at IS NULL
      AND status = 'approved'
  `).run(accountName, application.id);

  if (result.changes !== 1) {
    return res.status(403).json({
      success: false,
      message: "Código já utilizado."
    });
  }

  console.log(
    `MTA: código utilizado pela conta ${accountName}`
  );

  return res.json({
    success: true,
    message: "Jogador liberado!",
    characterName: application.character_name
  });
});

// REGISTRAR CÓDIGO GERADO PELO MTA
app.post("/api/mta/challenge", (req, res) => {
  const secret = req.get("x-api-secret");

  if (!secret || !safeCompare(secret, CONFIG.apiSecret)) {
    return res.status(401).json({ success: false });
  }

  const code = String(req.body.code || "").trim().toUpperCase();
  const accountName = String(req.body.accountName || "").trim();

  if (!/^[A-F0-9]{12}$/.test(code) ||
      !accountName || accountName.length > 64) {
    return res.status(400).json({
      success: false,
      message: "Dados inválidos."
    });
  }

  try {
    createMtaRelease.run(hashCode(code), accountName);

    return res.json({
      success: true,
      message: "Código registrado."
    });
  } catch (error) {
    if (error.code === "SQLITE_CONSTRAINT_UNIQUE") {
      return res.status(409).json({
        success: false,
        message: "Código já registrado."
      });
    }

    console.error("Erro ao registrar código:", error);
    return res.status(500).json({ success: false });
  }
});

// CONSULTAR APROVAÇÃO DO MTA
app.post("/api/mta/status", (req, res) => {
  const secret = req.get("x-api-secret");

  if (!secret || !safeCompare(secret, CONFIG.apiSecret)) {
    return res.status(401).json({ success: false });
  }

  const code = String(req.body.code || "").trim().toUpperCase();
  const accountName = String(req.body.accountName || "").trim();

  if (!/^[A-F0-9]{12}$/.test(code) || !accountName) {
    return res.status(400).json({ success: false });
  }

  const release = db.prepare(`
    SELECT * FROM mta_releases
    WHERE mta_code_hash = ?
      AND mta_account = ?
  `).get(hashCode(code), accountName);

  if (!release) {
    return res.json({ success: false, status: "not_found" });
  }

  if (release.status === "approved") {
    const result = db.prepare(`
      UPDATE mta_releases
      SET status = 'redeemed'
      WHERE id = ? AND status = 'approved'
    `).run(release.id);

    if (result.changes === 1) {
      return res.json({
        success: true,
        status: "approved",
        message: "Jogador liberado!"
      });
    }

    return res.json({ success: false, status: "used" });
  }

  return res.json({
    success: false,
    status: release.status
  });
});


// ======================================
// INICIALIZAÇÃO
// ======================================

async function start() {
  try {
    await registerCommands();

    app.listen(CONFIG.port, "0.0.0.0", () => {
      console.log(`API Lisboa iniciada na porta ${CONFIG.port}`);
    });

    await client.login(CONFIG.token);

  } catch (error) {
    console.error("Erro ao iniciar:", error);
    process.exit(1);
  }
}

client.once(Events.ClientReady, bot => {
  console.log("----------------------------------");
  console.log("🇵🇹 LISBOA ROLEPLAY ONLINE");
  console.log(`Bot: ${bot.user.tag}`);
  console.log("----------------------------------");

  bot.user.setActivity("Lisboa Roleplay | MTA");
});

start();
