// ╔══════════════════════════════════════════════════════════╗
// ║          N E X U S B O T  v3.0 — bot.js                 ║
// ║  Mehr als 60 Commands, 12+ Module, vollständiges System  ║
// ╚══════════════════════════════════════════════════════════╝

const {
  Client, GatewayIntentBits, EmbedBuilder, PermissionsBitField,
  ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder,
  ModalBuilder, TextInputBuilder, TextInputStyle, Events, ActivityType,
  ChannelType, AuditLogEvent, Collection, AttachmentBuilder
} = require('discord.js');
const express = require('express');
const session = require('express-session');
const axios = require('axios');
const fs = require('fs');
const path = require('path');

// ─── ENV / CONFIG ─────────────────────────────────────────────
const CONFIG = {
  BOT_TOKEN:      process.env.BOT_TOKEN      || 'YOUR_BOT_TOKEN',
  CLIENT_ID:      process.env.CLIENT_ID      || 'YOUR_CLIENT_ID',
  CLIENT_SECRET:  process.env.CLIENT_SECRET  || 'YOUR_CLIENT_SECRET',
  REDIRECT_URI:   process.env.REDIRECT_URI   || 'http://localhost:3000/auth/callback',
  SESSION_SECRET: process.env.SESSION_SECRET || 'change-me-to-random-string',
  PORT:           process.env.PORT           || 3000,
  PREFIX:         process.env.PREFIX         || '!',
};

// ─── CLIENT ───────────────────────────────────────────────────
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildPresences,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.DirectMessages,
  ]
});

// ─── IN-MEMORY DATABASES ──────────────────────────────────────
// Production: Ersetze mit MongoDB / SQLite

const db = {
  settings:   new Map(), // guildId → settings object
  xp:         new Map(), // "guildId:userId" → { xp, level, totalMessages }
  warnings:   new Map(), // "guildId:userId" → [{ reason, mod, timestamp }]
  economy:    new Map(), // "guildId:userId" → { balance, bank, lastDaily, lastWork }
  tickets:    new Map(), // channelId → { userId, guildId, opened }
  tempVoice:  new Map(), // channelId → ownerId
  polls:      new Map(), // messageId → { question, options, votes: {optionIndex: Set<userId>} }
  reminders:  new Map(), // userId → [{ message, time, channelId }]
  giveaways:  new Map(), // messageId → { prize, endTime, hostId, guildId, channelId, entries: Set }
  afk:        new Map(), // "guildId:userId" → { reason, since }
  tags:       new Map(), // "guildId:name" → content
  starboard:  new Map(), // messageId → starboard messageId
  counting:   new Map(), // guildId → { channelId, current, lastUserId }
  reactionRoles: new Map(), // "guildId:messageId" → { emojiId: roleId }
};

// ─── DEFAULT SETTINGS ─────────────────────────────────────────
function getSettings(guildId) {
  if (!db.settings.has(guildId)) {
    db.settings.set(guildId, {
      prefix: CONFIG.PREFIX,
      welcome:    { enabled: false, channelId: null, message: 'Willkommen {user}! Du bist Member #{count} 🎉', embed: true, color: '#00ffcc', dmEnabled: false, dmMessage: '' },
      leave:      { enabled: false, channelId: null, message: '**{tag}** hat uns verlassen 👋' },
      automod:    { enabled: false, antiSpam: false, antiSpamThreshold: 5, linkFilter: false, capsFilter: false, capsPercent: 70, badWords: [], antiMassMention: false, mentionLimit: 5, antiRaid: false },
      leveling:   { enabled: false, channelId: null, xpMin: 15, xpMax: 25, cooldown: 60000, announce: true, levelUpMsg: '🎉 {user} hat **Level {level}** erreicht!', roleRewards: {} },
      economy:    { enabled: false, currencyName: 'Coins', currencyEmoji: '🪙', dailyAmount: 200, workMin: 50, workMax: 300, robberyEnabled: false },
      logs:       { enabled: false, channelId: null, events: { messageDelete: true, messageEdit: true, memberJoin: true, memberLeave: true, memberBan: true, memberUnban: true, roleCreate: true, channelCreate: true, voiceJoin: true } },
      tickets:    { enabled: false, categoryId: null, channelId: null, supportRoleId: null, maxPerUser: 1, transcript: false },
      starboard:  { enabled: false, channelId: null, threshold: 3, emoji: '⭐' },
      counting:   { enabled: false, channelId: null, current: 0, lastUserId: null, failReset: true },
      tempVoice:  { enabled: false, categoryId: null, createChannelId: null },
      autoRole:   { enabled: false, roleIds: [] },
      music:      { enabled: true, djRoleId: null, maxQueueSize: 100 },
      reactionRoles: { enabled: false },
    });
  }
  return db.settings.get(guildId);
}

// ─── HELPERS ──────────────────────────────────────────────────
const sleep = ms => new Promise(r => setTimeout(r, ms));

const formatTime = (ms) => {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);
  if (d > 0) return `${d}d ${h % 24}h`;
  if (h > 0) return `${h}h ${m % 60}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
};

const formatNumber = n => n.toLocaleString('de-DE');

const randomInt = (min, max) => Math.floor(Math.random() * (max - min + 1)) + min;

const successEmbed = (desc) => new EmbedBuilder().setColor('#00ffcc').setDescription(`✅ ${desc}`);
const errorEmbed = (desc) => new EmbedBuilder().setColor('#ff2f7b').setDescription(`❌ ${desc}`);
const infoEmbed = (desc) => new EmbedBuilder().setColor('#7b2fff').setDescription(`ℹ️ ${desc}`);

// ─── XP SYSTEM ────────────────────────────────────────────────
const xpCooldowns = new Map();

function getUserXP(guildId, userId) {
  const key = `${guildId}:${userId}`;
  if (!db.xp.has(key)) db.xp.set(key, { xp: 0, level: 0, totalMessages: 0 });
  return db.xp.get(key);
}

function calcLevel(xp) { return Math.floor(0.1 * Math.sqrt(xp)); }
function xpForLevel(level) { return Math.pow(level / 0.1, 2); }

function getLeaderboard(guildId) {
  const entries = [];
  for (const [key, data] of db.xp.entries()) {
    if (key.startsWith(guildId + ':')) {
      const userId = key.split(':')[1];
      entries.push({ userId, ...data });
    }
  }
  return entries.sort((a, b) => b.xp - a.xp).slice(0, 10);
}

// ─── ECONOMY ──────────────────────────────────────────────────
function getEconomy(guildId, userId) {
  const key = `${guildId}:${userId}`;
  if (!db.economy.has(key)) db.economy.set(key, { balance: 0, bank: 0, lastDaily: 0, lastWork: 0, totalEarned: 0 });
  return db.economy.get(key);
}

// ─── WARNINGS ─────────────────────────────────────────────────
function getWarnings(guildId, userId) {
  const key = `${guildId}:${userId}`;
  if (!db.warnings.has(key)) db.warnings.set(key, []);
  return db.warnings.get(key);
}

// ─── SPAM TRACKER ─────────────────────────────────────────────
const spamTracker = new Map();

// ═══════════════════════════════════════════════════════════════
//   E V E N T S
// ═══════════════════════════════════════════════════════════════

// ─── READY ────────────────────────────────────────────────────
client.once(Events.ClientReady, () => {
  console.log(`✅ NexusBot v3.0 ist online als ${client.user.tag}`);
  console.log(`📊 ${client.guilds.cache.size} Server | ${client.users.cache.size} Users`);

  const statuses = [
    { type: ActivityType.Watching, name: () => `${client.guilds.cache.size} Server` },
    { type: ActivityType.Playing,  name: () => `${CONFIG.PREFIX}help` },
    { type: ActivityType.Listening,name: () => `${client.users.cache.size} Members` },
    { type: ActivityType.Watching, name: () => `nexusbot.gg` },
  ];
  let i = 0;
  const rotate = () => {
    const s = statuses[i++ % statuses.length];
    client.user.setActivity(s.name(), { type: s.type });
  };
  rotate();
  setInterval(rotate, 20000);

  // Check giveaways / reminders every 10s
  setInterval(checkGiveaways, 10000);
  setInterval(checkReminders, 10000);
});

// ─── MEMBER JOIN ──────────────────────────────────────────────
client.on(Events.GuildMemberAdd, async (member) => {
  const s = getSettings(member.guild.id);

  // Auto-Role
  if (s.autoRole.enabled && s.autoRole.roleIds.length > 0) {
    for (const roleId of s.autoRole.roleIds) {
      const role = member.guild.roles.cache.get(roleId);
      if (role) await member.roles.add(role).catch(() => {});
    }
  }

  // Welcome Message
  if (s.welcome.enabled && s.welcome.channelId) {
    const ch = member.guild.channels.cache.get(s.welcome.channelId);
    if (ch) {
      const text = s.welcome.message
        .replace(/{user}/g, `<@${member.id}>`)
        .replace(/{username}/g, member.user.username)
        .replace(/{tag}/g, member.user.tag)
        .replace(/{server}/g, member.guild.name)
        .replace(/{count}/g, member.guild.memberCount);

      if (s.welcome.embed) {
        const embed = new EmbedBuilder()
          .setColor(s.welcome.color || '#00ffcc')
          .setTitle(`👋 Willkommen auf ${member.guild.name}!`)
          .setDescription(text)
          .setThumbnail(member.user.displayAvatarURL({ dynamic: true, size: 256 }))
          .addFields(
            { name: '📛 Nutzer', value: member.user.tag, inline: true },
            { name: '🆔 ID', value: member.id, inline: true },
            { name: '📅 Account-Alter', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true },
            { name: '👥 Mitglied', value: `#${member.guild.memberCount}`, inline: true }
          )
          .setFooter({ text: member.guild.name, iconURL: member.guild.iconURL() })
          .setTimestamp();
        await ch.send({ embeds: [embed] });
      } else {
        await ch.send(text);
      }
    }
  }

  // DM Welcome
  if (s.welcome.dmEnabled && s.welcome.dmMessage) {
    try {
      await member.send(s.welcome.dmMessage.replace(/{user}/g, member.user.username).replace(/{server}/g, member.guild.name));
    } catch {}
  }

  // Log
  await sendLog(member.guild, 'memberJoin', new EmbedBuilder()
    .setColor('#00ffcc').setTitle('📥 Member beigetreten')
    .setThumbnail(member.user.displayAvatarURL())
    .setDescription(`<@${member.id}> **${member.user.tag}**`)
    .addFields(
      { name: 'Account erstellt', value: `<t:${Math.floor(member.user.createdTimestamp / 1000)}:R>`, inline: true },
      { name: 'Mitglied #', value: `${member.guild.memberCount}`, inline: true }
    ).setTimestamp()
  );
});

// ─── MEMBER LEAVE ─────────────────────────────────────────────
client.on(Events.GuildMemberRemove, async (member) => {
  const s = getSettings(member.guild.id);

  if (s.leave.enabled && s.leave.channelId) {
    const ch = member.guild.channels.cache.get(s.leave.channelId);
    if (ch) {
      const text = s.leave.message
        .replace(/{user}/g, `<@${member.id}>`)
        .replace(/{tag}/g, member.user.tag)
        .replace(/{server}/g, member.guild.name);
      const embed = new EmbedBuilder().setColor('#ff2f7b')
        .setDescription(`👋 ${text}`).setTimestamp()
        .setThumbnail(member.user.displayAvatarURL());
      await ch.send({ embeds: [embed] });
    }
  }

  await sendLog(member.guild, 'memberLeave', new EmbedBuilder()
    .setColor('#ff2f7b').setTitle('📤 Member verlassen')
    .setDescription(`**${member.user.tag}** (${member.id})`)
    .addFields({ name: 'Rollen', value: member.roles.cache.filter(r => r.id !== member.guild.id).map(r => r.name).join(', ') || 'Keine', inline: false })
    .setTimestamp()
  );
});

// ─── MEMBER BAN ───────────────────────────────────────────────
client.on(Events.GuildBanAdd, async (ban) => {
  await sendLog(ban.guild, 'memberBan', new EmbedBuilder()
    .setColor('#ff0000').setTitle('🔨 Member gebannt')
    .setDescription(`**${ban.user.tag}** (${ban.user.id})`)
    .addFields({ name: 'Grund', value: ban.reason || 'Kein Grund angegeben', inline: false })
    .setTimestamp()
  );
});

// ─── MEMBER UNBAN ─────────────────────────────────────────────
client.on(Events.GuildBanRemove, async (ban) => {
  await sendLog(ban.guild, 'memberUnban', new EmbedBuilder()
    .setColor('#00ff88').setTitle('✅ Member entbannt')
    .setDescription(`**${ban.user.tag}** (${ban.user.id})`).setTimestamp()
  );
});

// ─── MESSAGE DELETE LOG ───────────────────────────────────────
client.on(Events.MessageDelete, async (message) => {
  if (message.author?.bot || !message.guild) return;
  await sendLog(message.guild, 'messageDelete', new EmbedBuilder()
    .setColor('#ff6b00').setTitle('🗑️ Nachricht gelöscht')
    .addFields(
      { name: 'Autor', value: `<@${message.author?.id}> (${message.author?.tag})`, inline: true },
      { name: 'Kanal', value: `<#${message.channelId}>`, inline: true },
      { name: 'Inhalt', value: message.content?.slice(0, 1000) || '*Kein Text*', inline: false }
    ).setTimestamp()
  );
});

// ─── MESSAGE EDIT LOG ─────────────────────────────────────────
client.on(Events.MessageUpdate, async (oldMsg, newMsg) => {
  if (oldMsg.author?.bot || !oldMsg.guild || oldMsg.content === newMsg.content) return;
  await sendLog(oldMsg.guild, 'messageEdit', new EmbedBuilder()
    .setColor('#ffd700').setTitle('✏️ Nachricht bearbeitet')
    .setURL(newMsg.url)
    .addFields(
      { name: 'Autor', value: `<@${oldMsg.author?.id}>`, inline: true },
      { name: 'Kanal', value: `<#${oldMsg.channelId}>`, inline: true },
      { name: 'Vorher', value: oldMsg.content?.slice(0, 500) || '-', inline: false },
      { name: 'Nachher', value: newMsg.content?.slice(0, 500) || '-', inline: false }
    ).setTimestamp()
  );
});

// ─── VOICE STATE LOGS & TEMP VOICE ───────────────────────────
client.on(Events.VoiceStateUpdate, async (oldState, newState) => {
  const s = getSettings(newState.guild.id);

  // Temp Voice: User tritt in "Create"-Channel
  if (s.tempVoice.enabled && newState.channelId === s.tempVoice.createChannelId) {
    const category = s.tempVoice.categoryId
      ? newState.guild.channels.cache.get(s.tempVoice.categoryId)
      : newState.channel?.parent;

    const newCh = await newState.guild.channels.create({
      name: `🎮 ${newState.member.displayName}`,
      type: ChannelType.GuildVoice,
      parent: category?.id,
      permissionOverwrites: [
        { id: newState.member.id, allow: [PermissionsBitField.Flags.ManageChannels, PermissionsBitField.Flags.MuteMembers, PermissionsBitField.Flags.DeafenMembers] }
      ]
    }).catch(() => null);

    if (newCh) {
      await newState.member.voice.setChannel(newCh).catch(() => {});
      db.tempVoice.set(newCh.id, newState.member.id);
    }
  }

  // Temp Voice: Auto-delete when empty
  if (oldState.channelId && db.tempVoice.has(oldState.channelId)) {
    const ch = oldState.guild.channels.cache.get(oldState.channelId);
    if (ch && ch.members.size === 0) {
      await ch.delete().catch(() => {});
      db.tempVoice.delete(oldState.channelId);
    }
  }

  // Voice Log
  if (newState.channelId && !oldState.channelId) {
    await sendLog(newState.guild, 'voiceJoin', new EmbedBuilder()
      .setColor('#7b2fff').setTitle('🔊 Voice beigetreten')
      .setDescription(`<@${newState.member.id}> → **${newState.channel?.name}**`).setTimestamp()
    );
  }
});

// ─── REACTION HANDLER (Starboard + Reaction Roles) ────────────
client.on(Events.MessageReactionAdd, async (reaction, user) => {
  if (user.bot) return;
  if (reaction.partial) await reaction.fetch().catch(() => {});
  if (reaction.message.partial) await reaction.message.fetch().catch(() => {});

  const guild = reaction.message.guild;
  if (!guild) return;
  const s = getSettings(guild.id);

  // ─ Starboard ─
  if (s.starboard.enabled && s.starboard.channelId) {
    const emoji = reaction.emoji.name;
    if (emoji === s.starboard.emoji || emoji === '⭐') {
      const count = reaction.count;
      if (count >= s.starboard.threshold) {
        const sbCh = guild.channels.cache.get(s.starboard.channelId);
        if (sbCh && !db.starboard.has(reaction.message.id)) {
          db.starboard.set(reaction.message.id, true);
          const embed = new EmbedBuilder()
            .setColor('#FFD700')
            .setAuthor({ name: reaction.message.author.tag, iconURL: reaction.message.author.displayAvatarURL() })
            .setDescription(reaction.message.content || '')
            .addFields({ name: 'Original', value: `[Zur Nachricht](${reaction.message.url})`, inline: true })
            .setTimestamp(reaction.message.createdAt);
          if (reaction.message.attachments.first()) embed.setImage(reaction.message.attachments.first().url);
          await sbCh.send({ content: `${s.starboard.emoji} **${count}** | <#${reaction.message.channelId}>`, embeds: [embed] });
        }
      }
    }
  }

  // ─ Reaction Roles ─
  const rrKey = `${guild.id}:${reaction.message.id}`;
  if (s.reactionRoles.enabled && db.reactionRoles.has(rrKey)) {
    const map = db.reactionRoles.get(rrKey);
    const emojiKey = reaction.emoji.id || reaction.emoji.name;
    if (map[emojiKey]) {
      const member = await guild.members.fetch(user.id).catch(() => null);
      const role = guild.roles.cache.get(map[emojiKey]);
      if (member && role) await member.roles.add(role).catch(() => {});
    }
  }

  // ─ Poll votes ─
  if (db.polls.has(reaction.message.id)) {
    const poll = db.polls.get(reaction.message.id);
    const optionEmojis = ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣'];
    const idx = optionEmojis.indexOf(reaction.emoji.name);
    if (idx !== -1 && poll.votes[idx]) {
      poll.votes[idx].add(user.id);
    }
  }
});

client.on(Events.MessageReactionRemove, async (reaction, user) => {
  if (user.bot) return;
  const guild = reaction.message.guild;
  if (!guild) return;
  const s = getSettings(guild.id);

  const rrKey = `${guild.id}:${reaction.message.id}`;
  if (s.reactionRoles.enabled && db.reactionRoles.has(rrKey)) {
    const map = db.reactionRoles.get(rrKey);
    const emojiKey = reaction.emoji.id || reaction.emoji.name;
    if (map[emojiKey]) {
      const member = await guild.members.fetch(user.id).catch(() => null);
      const role = guild.roles.cache.get(map[emojiKey]);
      if (member && role) await member.roles.remove(role).catch(() => {});
    }
  }
});

// ─── COUNTING GAME + AFK ──────────────────────────────────────
client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;
  const s = getSettings(message.guild.id);

  // AFK check – jemand wird erwähnt
  if (message.mentions.users.size > 0) {
    for (const [uid, u] of message.mentions.users) {
      const key = `${message.guild.id}:${uid}`;
      if (db.afk.has(key)) {
        const afkData = db.afk.get(key);
        const embed = new EmbedBuilder().setColor('#ffd700')
          .setDescription(`💤 **${u.tag}** ist AFK seit <t:${Math.floor(afkData.since / 1000)}:R>\n> ${afkData.reason || 'Kein Grund'}`);
        await message.reply({ embeds: [embed] });
      }
    }
  }

  // AFK zurücksetzen wenn User schreibt
  const afkKey = `${message.guild.id}:${message.author.id}`;
  if (db.afk.has(afkKey) && !message.content.startsWith(`${s.prefix}afk`)) {
    db.afk.delete(afkKey);
    const embed = successEmbed(`Willkommen zurück, ${message.author}! Dein AFK-Status wurde entfernt.`);
    const msg = await message.reply({ embeds: [embed] });
    setTimeout(() => msg.delete().catch(() => {}), 5000);
  }

  // Counting game
  if (s.counting.enabled && s.counting.channelId === message.channelId) {
    const counting = db.counting.get(message.guild.id) || { current: 0, lastUserId: null };
    const num = parseInt(message.content.trim());

    if (isNaN(num) || num !== counting.current + 1) {
      if (s.counting.failReset) {
        counting.current = 0;
        counting.lastUserId = null;
        db.counting.set(message.guild.id, counting);
        await message.react('❌');
        await message.reply(`❌ Falsch! Der Zähler wurde zurückgesetzt. Fang mit **1** an.`);
      } else {
        await message.react('❌');
      }
      return;
    }

    if (counting.lastUserId === message.author.id) {
      await message.react('❌');
      await message.reply('❌ Du kannst nicht zweimal hintereinander zählen!');
      return;
    }

    counting.current++;
    counting.lastUserId = message.author.id;
    db.counting.set(message.guild.id, counting);
    await message.react('✅');
    return;
  }
});

// ─── MAIN MESSAGE HANDLER ─────────────────────────────────────
client.on(Events.MessageCreate, async (message) => {
  if (message.author.bot || !message.guild) return;
  const s = getSettings(message.guild.id);

  // ─── AutoMod ─────────────────────────────────────────────
  if (s.automod.enabled && !message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)) {

    // Anti-Spam
    if (s.automod.antiSpam) {
      const spamKey = `${message.guild.id}:${message.author.id}`;
      const now = Date.now();
      const msgs = spamTracker.get(spamKey) || [];
      msgs.push(now);
      const recent = msgs.filter(t => now - t < 5000);
      spamTracker.set(spamKey, recent);
      if (recent.length >= s.automod.antiSpamThreshold) {
        await message.channel.bulkDelete(recent.length, true).catch(() => {});
        const warn = await message.channel.send({ embeds: [errorEmbed(`${message.author}, kein Spam erlaubt! Du wurdest verwarnt.`)] });
        setTimeout(() => warn.delete().catch(() => {}), 5000);
        // Auto-warn
        const warnings = getWarnings(message.guild.id, message.author.id);
        warnings.push({ reason: 'Auto-Mod: Spam', mod: client.user.id, timestamp: Date.now() });
        return;
      }
    }

    // Link Filter
    if (s.automod.linkFilter && /(https?:\/\/|discord\.gg\/)\S+/gi.test(message.content)) {
      await message.delete().catch(() => {});
      const w = await message.channel.send({ embeds: [errorEmbed(`${message.author}, Links sind nicht erlaubt!`)] });
      setTimeout(() => w.delete().catch(() => {}), 5000);
      return;
    }

    // Caps Filter
    if (s.automod.capsFilter && message.content.length > 15) {
      const letters = message.content.replace(/[^a-zA-Z]/g, '');
      const caps = message.content.replace(/[^A-Z]/g, '');
      if (letters.length > 0 && (caps.length / letters.length) * 100 > s.automod.capsPercent) {
        await message.delete().catch(() => {});
        const w = await message.channel.send({ embeds: [errorEmbed(`${message.author}, bitte kein übermäßiges CAPS!`)] });
        setTimeout(() => w.delete().catch(() => {}), 5000);
        return;
      }
    }

    // Bad Words
    if (s.automod.badWords.length > 0) {
      const lower = message.content.toLowerCase();
      if (s.automod.badWords.some(w => lower.includes(w))) {
        await message.delete().catch(() => {});
        return;
      }
    }

    // Anti-Mass Mention
    if (s.automod.antiMassMention && message.mentions.users.size >= s.automod.mentionLimit) {
      await message.delete().catch(() => {});
      await message.member.timeout(5 * 60 * 1000, 'Auto-Mod: Mass-Mention').catch(() => {});
      const w = await message.channel.send({ embeds: [errorEmbed(`${message.author} wurde für 5 Minuten getimeouted (Mass-Mention).`)] });
      setTimeout(() => w.delete().catch(() => {}), 8000);
      return;
    }
  }

  // ─── Leveling ─────────────────────────────────────────────
  if (s.leveling.enabled) {
    const coolKey = `${message.guild.id}:${message.author.id}`;
    const now = Date.now();
    if (!xpCooldowns.has(coolKey) || now - xpCooldowns.get(coolKey) > s.leveling.cooldown) {
      xpCooldowns.set(coolKey, now);
      const data = getUserXP(message.guild.id, message.author.id);
      data.xp += randomInt(s.leveling.xpMin, s.leveling.xpMax);
      data.totalMessages++;
      const newLevel = calcLevel(data.xp);
      if (newLevel > data.level) {
        data.level = newLevel;
        if (s.leveling.announce) {
          const ch = s.leveling.channelId ? message.guild.channels.cache.get(s.leveling.channelId) : message.channel;
          if (ch) {
            const lvlMsg = s.leveling.levelUpMsg
              .replace(/{user}/g, `<@${message.author.id}>`)
              .replace(/{level}/g, newLevel);
            const embed = new EmbedBuilder().setColor('#FFD700')
              .setThumbnail(message.author.displayAvatarURL())
              .setDescription(lvlMsg)
              .setTimestamp();
            await ch.send({ embeds: [embed] });
          }
        }
        // Role Rewards
        if (s.leveling.roleRewards[newLevel]) {
          const role = message.guild.roles.cache.get(s.leveling.roleRewards[newLevel]);
          if (role) await message.member.roles.add(role).catch(() => {});
        }
      }
    }
  }

  // ─── PREFIX CHECK ─────────────────────────────────────────
  if (!message.content.startsWith(s.prefix)) return;
  const args = message.content.slice(s.prefix.length).trim().split(/\s+/);
  const cmd = args.shift().toLowerCase();

  // ─── COMMAND HANDLER ──────────────────────────────────────
  try {
    await handleCommand(cmd, args, message, s);
  } catch (err) {
    console.error(`Command error [${cmd}]:`, err);
    await message.reply({ embeds: [errorEmbed(`Ein Fehler ist aufgetreten: ${err.message}`)] }).catch(() => {});
  }
});

// ─── BUTTON INTERACTIONS ──────────────────────────────────────
client.on(Events.InteractionCreate, async (interaction) => {
  if (interaction.isButton()) {
    const [type, ...data] = interaction.customId.split(':');

    // Ticket close button
    if (type === 'ticket_close') {
      if (!interaction.member.permissions.has(PermissionsBitField.Flags.ManageChannels)) {
        return interaction.reply({ embeds: [errorEmbed('Keine Berechtigung!')], ephemeral: true });
      }
      const ticket = db.tickets.get(interaction.channelId);
      if (ticket) {
        await interaction.reply({ embeds: [infoEmbed('Ticket wird in 5 Sekunden geschlossen...')] });
        setTimeout(() => interaction.channel.delete().catch(() => {}), 5000);
        db.tickets.delete(interaction.channelId);
      }
    }

    // Giveaway join button
    if (type === 'giveaway_join') {
      const msgId = data[0];
      const giveaway = db.giveaways.get(msgId);
      if (!giveaway) return interaction.reply({ embeds: [errorEmbed('Dieses Giveaway existiert nicht mehr.')], ephemeral: true });
      if (Date.now() > giveaway.endTime) return interaction.reply({ embeds: [errorEmbed('Das Giveaway ist bereits beendet.')], ephemeral: true });

      if (giveaway.entries.has(interaction.user.id)) {
        giveaway.entries.delete(interaction.user.id);
        return interaction.reply({ embeds: [infoEmbed(`Du hast das Giveaway verlassen. (${giveaway.entries.size} Teilnehmer)`)], ephemeral: true });
      } else {
        giveaway.entries.add(interaction.user.id);
        return interaction.reply({ embeds: [successEmbed(`Du nimmst am Giveaway teil! 🎉 (${giveaway.entries.size} Teilnehmer)`)], ephemeral: true });
      }
    }

    // Ticket open button
    if (type === 'ticket_create') {
      const guildId = data[0];
      const s = getSettings(guildId);
      const guild = client.guilds.cache.get(guildId);
      if (!guild || !s.tickets.enabled) return;

      // Check max tickets
      const existing = guild.channels.cache.find(ch => db.tickets.get(ch.id)?.userId === interaction.user.id);
      if (existing) return interaction.reply({ embeds: [errorEmbed(`Du hast bereits ein offenes Ticket: <#${existing.id}>`)], ephemeral: true });

      const overrides = [
        { id: guild.roles.everyone, deny: [PermissionsBitField.Flags.ViewChannel] },
        { id: interaction.user.id, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] },
      ];
      if (s.tickets.supportRoleId) {
        overrides.push({ id: s.tickets.supportRoleId, allow: [PermissionsBitField.Flags.ViewChannel, PermissionsBitField.Flags.SendMessages] });
      }

      const ticketCh = await guild.channels.create({
        name: `🎟️-${interaction.user.username}`,
        type: ChannelType.GuildText,
        parent: s.tickets.categoryId || null,
        permissionOverwrites: overrides,
      });

      db.tickets.set(ticketCh.id, { userId: interaction.user.id, guildId, opened: Date.now() });

      const closeBtn = new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(`ticket_close`).setLabel('🔒 Ticket schließen').setStyle(ButtonStyle.Danger)
      );

      const embed = new EmbedBuilder().setColor('#00ffcc')
        .setTitle('🎟️ Support Ticket')
        .setDescription(`Hallo <@${interaction.user.id}>! Beschreibe dein Anliegen.\n\nEin Supporter wird sich bald melden.`)
        .setTimestamp();

      await ticketCh.send({ content: s.tickets.supportRoleId ? `<@&${s.tickets.supportRoleId}>` : '', embeds: [embed], components: [closeBtn] });
      await interaction.reply({ embeds: [successEmbed(`Dein Ticket wurde erstellt: <#${ticketCh.id}>`)], ephemeral: true });
    }
  }

  // Modal submissions
  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'tag_modal') {
      const name = interaction.fields.getTextInputValue('tag_name').toLowerCase();
      const content = interaction.fields.getTextInputValue('tag_content');
      db.tags.set(`${interaction.guildId}:${name}`, content);
      await interaction.reply({ embeds: [successEmbed(`Tag **${name}** erstellt/aktualisiert.`)] });
    }
  }
});

// ═══════════════════════════════════════════════════════════════
//   C O M M A N D S
// ═══════════════════════════════════════════════════════════════

async function handleCommand(cmd, args, message, s) {
  const { guild, member, channel, author } = message;
  const isAdmin = member.permissions.has(PermissionsBitField.Flags.Administrator);
  const isMod   = member.permissions.has(PermissionsBitField.Flags.ManageMessages);

  // ─── ALLGEMEIN ────────────────────────────────────────────

  switch (cmd) {

  // ── PING ──
  case 'ping': {
    const start = Date.now();
    const msg = await message.reply('🏓 Messe...');
    const latency = Date.now() - start;
    await msg.edit({ embeds: [new EmbedBuilder().setColor('#00ffcc')
      .setTitle('🏓 Pong!')
      .addFields(
        { name: '⚡ Bot-Latenz', value: `${latency}ms`, inline: true },
        { name: '💓 API-Latenz', value: `${client.ws.ping}ms`, inline: true },
        { name: '🟢 Status', value: client.ws.ping < 100 ? 'Ausgezeichnet' : client.ws.ping < 200 ? 'Gut' : 'Schlecht', inline: true }
      )], content: null });
    break;
  }

  // ── HELP ──
  case 'help': {
    const page = args[0] || 'all';
    const embed = new EmbedBuilder().setColor('#7b2fff')
      .setTitle('📋 NexusBot v3.0 — Command-Hilfe')
      .setThumbnail(client.user.displayAvatarURL())
      .setFooter({ text: `Prefix: ${s.prefix} | Seiten: !help mod | eco | fun | level | util` });

    if (page === 'mod') {
      embed.setDescription('🛡️ **Moderations-Commands**')
        .addFields(
          { name: 'Kick/Ban', value: '`kick` `ban` `unban` `softban`', inline: true },
          { name: 'Timeout', value: '`timeout` `untimeout`', inline: true },
          { name: 'Nachrichten', value: '`clear` `slowmode`', inline: true },
          { name: 'Warns', value: '`warn` `warnings` `clearwarns`', inline: true },
          { name: 'Lock', value: '`lock` `unlock`', inline: true },
          { name: 'Rollen', value: '`role add` `role remove`', inline: true },
        );
    } else if (page === 'eco') {
      embed.setDescription('💰 **Economy-Commands**')
        .addFields(
          { name: 'Geld', value: '`balance` `daily` `work` `rob`', inline: true },
          { name: 'Bank', value: '`deposit` `withdraw`', inline: true },
          { name: 'Spaß', value: '`slots` `coinflip`', inline: true },
          { name: 'Rangliste', value: '`richlist`', inline: true },
        );
    } else if (page === 'fun') {
      embed.setDescription('🎮 **Fun-Commands**')
        .addFields(
          { name: 'Spiele', value: '`8ball` `rps` `quiz` `tictactoe`', inline: true },
          { name: 'Zufällig', value: '`meme` `joke` `fact` `dice` `choose`', inline: true },
          { name: 'Bilder', value: '`cat` `dog` `fox`', inline: true },
          { name: 'Sonstig', value: '`say` `reverse` `mock` `emojify`', inline: true },
        );
    } else if (page === 'level') {
      embed.setDescription('⭐ **Level-Commands**')
        .addFields(
          { name: 'Rangsystem', value: '`rank` `leaderboard` `xp add` `xp set` `xp reset`', inline: false },
        );
    } else if (page === 'util') {
      embed.setDescription('🔧 **Utility-Commands**')
        .addFields(
          { name: 'Info', value: '`serverinfo` `userinfo` `roleinfo` `botinfo`', inline: true },
          { name: 'Tags', value: '`tag create` `tag delete` `tag list` `tag <name>`', inline: true },
          { name: 'Erinnerung', value: '`remind` `reminders`', inline: true },
          { name: 'AFK', value: '`afk` `unafk`', inline: true },
          { name: 'Polls', value: '`poll`', inline: true },
          { name: 'Giveaway', value: '`gstart` `gend` `greroll`', inline: true },
        );
    } else {
      embed.setDescription('Alle Commands — Benutze `!help <seite>` für Details')
        .addFields(
          { name: '🛡️ Moderation', value: '`!help mod`', inline: true },
          { name: '💰 Economy', value: '`!help eco`', inline: true },
          { name: '🎮 Fun', value: '`!help fun`', inline: true },
          { name: '⭐ Leveling', value: '`!help level`', inline: true },
          { name: '🔧 Utility', value: '`!help util`', inline: true },
        );
    }
    return message.reply({ embeds: [embed] });
  }

  // ── BOTINFO ──
  case 'botinfo': {
    const uptime = formatTime(client.uptime);
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff')
      .setTitle('🤖 NexusBot Info')
      .setThumbnail(client.user.displayAvatarURL())
      .addFields(
        { name: '🏷️ Name', value: client.user.tag, inline: true },
        { name: '🆔 ID', value: client.user.id, inline: true },
        { name: '📅 Erstellt', value: `<t:${Math.floor(client.user.createdTimestamp / 1000)}:R>`, inline: true },
        { name: '📊 Server', value: `${client.guilds.cache.size}`, inline: true },
        { name: '👥 User', value: `${client.users.cache.size}`, inline: true },
        { name: '⏱️ Uptime', value: uptime, inline: true },
        { name: '💾 RAM', value: `${(process.memoryUsage().heapUsed / 1024 / 1024).toFixed(1)} MB`, inline: true },
        { name: '📦 discord.js', value: 'v14', inline: true },
        { name: '🟢 Node.js', value: process.version, inline: true },
      )
      .setTimestamp()
    ]});
  }

  // ── SERVERINFO ──
  case 'serverinfo': {
    const g = guild;
    const online = g.members.cache.filter(m => m.presence?.status !== 'offline').size;
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff')
      .setTitle(`📊 ${g.name}`)
      .setThumbnail(g.iconURL({ dynamic: true, size: 256 }))
      .addFields(
        { name: '👑 Owner', value: `<@${g.ownerId}>`, inline: true },
        { name: '🆔 ID', value: g.id, inline: true },
        { name: '📅 Erstellt', value: `<t:${Math.floor(g.createdTimestamp / 1000)}:R>`, inline: true },
        { name: '👥 Members', value: `${g.memberCount}`, inline: true },
        { name: '🟢 Online', value: `${online}`, inline: true },
        { name: '🤖 Bots', value: `${g.members.cache.filter(m => m.user.bot).size}`, inline: true },
        { name: '💬 Kanäle', value: `${g.channels.cache.filter(c => c.type === ChannelType.GuildText).size} Text | ${g.channels.cache.filter(c => c.type === ChannelType.GuildVoice).size} Voice`, inline: true },
        { name: '🎭 Rollen', value: `${g.roles.cache.size}`, inline: true },
        { name: '😀 Emojis', value: `${g.emojis.cache.size}`, inline: true },
        { name: '🚀 Boost Level', value: `${g.premiumTier}`, inline: true },
        { name: '🚀 Boosts', value: `${g.premiumSubscriptionCount || 0}`, inline: true },
        { name: '✅ Verifikation', value: g.verificationLevel.toString(), inline: true },
      )
      .setImage(g.bannerURL({ size: 1024 }) || null)
      .setTimestamp()
    ]});
  }

  // ── USERINFO ──
  case 'userinfo': {
    const target = message.mentions.members.first() || member;
    const u = target.user;
    return message.reply({ embeds: [new EmbedBuilder().setColor('#00ffcc')
      .setTitle(`👤 ${u.tag}`)
      .setThumbnail(u.displayAvatarURL({ dynamic: true, size: 256 }))
      .addFields(
        { name: '🆔 ID', value: u.id, inline: true },
        { name: '🤖 Bot', value: u.bot ? 'Ja' : 'Nein', inline: true },
        { name: '📅 Account erstellt', value: `<t:${Math.floor(u.createdTimestamp / 1000)}:R>`, inline: true },
        { name: '📥 Beigetreten', value: `<t:${Math.floor(target.joinedTimestamp / 1000)}:R>`, inline: true },
        { name: '🎨 Nickname', value: target.nickname || 'Keiner', inline: true },
        { name: '⚡ Status', value: target.presence?.status || 'offline', inline: true },
        { name: `🎭 Rollen (${target.roles.cache.size - 1})`, value: target.roles.cache.filter(r => r.id !== guild.id).map(r => `<@&${r.id}>`).slice(0, 10).join(' ') || 'Keine', inline: false },
      )
      .setTimestamp()
    ]});
  }

  // ── ROLEINFO ──
  case 'roleinfo': {
    const role = message.mentions.roles.first() || guild.roles.cache.get(args[0]);
    if (!role) return message.reply({ embeds: [errorEmbed('Bitte erwähne eine Rolle oder gib die ID an.')] });
    return message.reply({ embeds: [new EmbedBuilder().setColor(role.hexColor)
      .setTitle(`🎭 Rolle: ${role.name}`)
      .addFields(
        { name: '🆔 ID', value: role.id, inline: true },
        { name: '🎨 Farbe', value: role.hexColor, inline: true },
        { name: '📌 Gepinnt', value: role.hoist ? 'Ja' : 'Nein', inline: true },
        { name: '🔔 Erwähnbar', value: role.mentionable ? 'Ja' : 'Nein', inline: true },
        { name: '👑 Managed', value: role.managed ? 'Ja' : 'Nein', inline: true },
        { name: '👥 Members', value: `${role.members.size}`, inline: true },
        { name: '📅 Erstellt', value: `<t:${Math.floor(role.createdTimestamp / 1000)}:R>`, inline: true },
      )
      .setTimestamp()
    ]});
  }

  // ─── MODERATION ───────────────────────────────────────────

  // ── KICK ──
  case 'kick': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const target = message.mentions.members.first();
    if (!target) return message.reply({ embeds: [errorEmbed('Nutzer erwähnen: `!kick @User [Grund]`')] });
    if (!target.kickable) return message.reply({ embeds: [errorEmbed('Diesen Nutzer kann ich nicht kicken.')] });
    const reason = args.slice(1).join(' ') || 'Kein Grund angegeben';
    await target.kick(reason);
    await sendLog(guild, 'memberBan', new EmbedBuilder().setColor('#ff6b00').setTitle('👢 Member gekickt')
      .addFields({ name: 'User', value: target.user.tag, inline: true }, { name: 'Mod', value: author.tag, inline: true }, { name: 'Grund', value: reason, inline: false }));
    return message.reply({ embeds: [successEmbed(`**${target.user.tag}** wurde gekickt.\nGrund: ${reason}`)] });
  }

  // ── BAN ──
  case 'ban': {
    if (!member.permissions.has(PermissionsBitField.Flags.BanMembers)) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const target = message.mentions.members.first();
    if (!target) return message.reply({ embeds: [errorEmbed('Nutzer erwähnen: `!ban @User [Grund]`')] });
    if (!target.bannable) return message.reply({ embeds: [errorEmbed('Diesen Nutzer kann ich nicht bannen.')] });
    const reason = args.slice(1).join(' ') || 'Kein Grund angegeben';
    await target.ban({ reason });
    return message.reply({ embeds: [successEmbed(`🔨 **${target.user.tag}** wurde gebannt.\nGrund: ${reason}`)] });
  }

  // ── SOFTBAN (ban + unban to clear messages) ──
  case 'softban': {
    if (!member.permissions.has(PermissionsBitField.Flags.BanMembers)) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const target = message.mentions.members.first();
    if (!target) return message.reply({ embeds: [errorEmbed('Nutzer erwähnen!')] });
    const reason = args.slice(1).join(' ') || 'Softban';
    await target.ban({ deleteMessageDays: 7, reason });
    await guild.members.unban(target.id, 'Softban');
    return message.reply({ embeds: [successEmbed(`🔨 **${target.user.tag}** wurde softgebannt (Nachrichten gelöscht).`)] });
  }

  // ── UNBAN ──
  case 'unban': {
    if (!member.permissions.has(PermissionsBitField.Flags.BanMembers)) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const userId = args[0];
    if (!userId) return message.reply({ embeds: [errorEmbed('User-ID angeben: `!unban <ID>`')] });
    await guild.members.unban(userId).catch(() => null);
    return message.reply({ embeds: [successEmbed(`Nutzer \`${userId}\` wurde entbannt.`)] });
  }

  // ── TIMEOUT ──
  case 'timeout':
  case 'mute': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const target = message.mentions.members.first();
    if (!target) return message.reply({ embeds: [errorEmbed('Nutzer erwähnen!')] });
    const durationArg = args[1] || '10m';
    const match = durationArg.match(/^(\d+)(s|m|h|d)$/);
    if (!match) return message.reply({ embeds: [errorEmbed('Ungültige Dauer. Beispiel: `10m`, `1h`, `2d`')] });
    const multipliers = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
    const ms = parseInt(match[1]) * multipliers[match[2]];
    const reason = args.slice(2).join(' ') || 'Kein Grund';
    await target.timeout(ms, reason);
    return message.reply({ embeds: [successEmbed(`⏱️ **${target.user.tag}** wurde für **${durationArg}** getimeouted.\nGrund: ${reason}`)] });
  }

  // ── UNTIMEOUT ──
  case 'untimeout':
  case 'unmute': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const target = message.mentions.members.first();
    if (!target) return message.reply({ embeds: [errorEmbed('Nutzer erwähnen!')] });
    await target.timeout(null);
    return message.reply({ embeds: [successEmbed(`✅ **${target.user.tag}**'s Timeout wurde aufgehoben.`)] });
  }

  // ── WARN ──
  case 'warn': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const target = message.mentions.members.first();
    if (!target) return message.reply({ embeds: [errorEmbed('Nutzer erwähnen!')] });
    const reason = args.slice(1).join(' ') || 'Kein Grund';
    const warnings = getWarnings(guild.id, target.id);
    warnings.push({ reason, mod: author.id, timestamp: Date.now() });
    try { await target.send({ embeds: [new EmbedBuilder().setColor('#ff6b00').setTitle(`⚠️ Verwarnung auf ${guild.name}`).setDescription(`**Grund:** ${reason}\n**Moderator:** ${author.tag}\n**Verwarnungen gesamt:** ${warnings.length}`)] }); } catch {}
    return message.reply({ embeds: [successEmbed(`⚠️ **${target.user.tag}** wurde verwarnt. (${warnings.length} Verwarnung(en))\nGrund: ${reason}`)] });
  }

  // ── WARNINGS ──
  case 'warnings': {
    const target = message.mentions.members.first() || member;
    const warns = getWarnings(guild.id, target.id);
    if (warns.length === 0) return message.reply({ embeds: [infoEmbed(`**${target.user.tag}** hat keine Verwarnungen.`)] });
    const embed = new EmbedBuilder().setColor('#ff6b00')
      .setTitle(`⚠️ Verwarnungen von ${target.user.tag}`)
      .setDescription(warns.map((w, i) => `**${i+1}.** ${w.reason}\n> Mod: <@${w.mod}> | <t:${Math.floor(w.timestamp/1000)}:R>`).join('\n\n'));
    return message.reply({ embeds: [embed] });
  }

  // ── CLEARWARNS ──
  case 'clearwarns': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const target = message.mentions.members.first();
    if (!target) return message.reply({ embeds: [errorEmbed('Nutzer erwähnen!')] });
    db.warnings.delete(`${guild.id}:${target.id}`);
    return message.reply({ embeds: [successEmbed(`Verwarnungen von **${target.user.tag}** wurden gelöscht.`)] });
  }

  // ── CLEAR ──
  case 'clear':
  case 'purge': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const amount = Math.min(Math.max(parseInt(args[0]) || 10, 1), 100);
    const filter = args[1];
    let msgs = await channel.messages.fetch({ limit: amount + 1 });
    if (filter === '--bots') msgs = msgs.filter(m => m.author.bot);
    else if (filter && filter.startsWith('<@')) {
      const uid = filter.replace(/[<@!>]/g, '');
      msgs = msgs.filter(m => m.author.id === uid);
    }
    const deleted = await channel.bulkDelete(msgs, true).catch(() => null);
    const info = await message.channel.send({ embeds: [successEmbed(`**${deleted?.size || 0}** Nachrichten gelöscht.`)] });
    setTimeout(() => info.delete().catch(() => {}), 4000);
    break;
  }

  // ── SLOWMODE ──
  case 'slowmode': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const seconds = parseInt(args[0]) || 0;
    await channel.setRateLimitPerUser(seconds);
    return message.reply({ embeds: [successEmbed(`Slowmode auf **${seconds}s** gesetzt.`)] });
  }

  // ── LOCK / UNLOCK ──
  case 'lock': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: false });
    return message.reply({ embeds: [successEmbed(`🔒 Kanal gesperrt.`)] });
  }
  case 'unlock': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    await channel.permissionOverwrites.edit(guild.roles.everyone, { SendMessages: null });
    return message.reply({ embeds: [successEmbed(`🔓 Kanal entsperrt.`)] });
  }

  // ── ROLE ADD/REMOVE ──
  case 'role': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const sub = args[0];
    const target = message.mentions.members.first();
    const role = message.mentions.roles.first();
    if (!target || !role) return message.reply({ embeds: [errorEmbed('Nutzer und Rolle erwähnen: `!role add @User @Role`')] });
    if (sub === 'add') {
      await target.roles.add(role);
      return message.reply({ embeds: [successEmbed(`Rolle **${role.name}** zu **${target.user.tag}** hinzugefügt.`)] });
    } else if (sub === 'remove') {
      await target.roles.remove(role);
      return message.reply({ embeds: [successEmbed(`Rolle **${role.name}** von **${target.user.tag}** entfernt.`)] });
    }
    break;
  }

  // ─── LEVELING ─────────────────────────────────────────────

  // ── RANK ──
  case 'rank': {
    if (!s.leveling.enabled) return message.reply({ embeds: [errorEmbed('Levelsystem ist deaktiviert.')] });
    const target = message.mentions.users.first() || author;
    const data = getUserXP(guild.id, target.id);
    const nextLvl = data.level + 1;
    const xpNeeded = Math.floor(xpForLevel(nextLvl) - data.xp);
    const progress = Math.floor((data.xp / xpForLevel(nextLvl)) * 20);
    const bar = '█'.repeat(progress) + '░'.repeat(20 - progress);
    return message.reply({ embeds: [new EmbedBuilder().setColor('#FFD700')
      .setTitle(`⭐ Rang von ${target.username}`)
      .setThumbnail(target.displayAvatarURL({ dynamic: true }))
      .addFields(
        { name: '🏆 Level', value: `${data.level}`, inline: true },
        { name: '✨ XP', value: `${formatNumber(data.xp)}`, inline: true },
        { name: '💬 Nachrichten', value: `${formatNumber(data.totalMessages)}`, inline: true },
        { name: '📈 Fortschritt', value: `\`${bar}\`\n${formatNumber(data.xp)} / ${formatNumber(Math.floor(xpForLevel(nextLvl)))} XP (${xpNeeded} fehlen)`, inline: false }
      ).setTimestamp()
    ]});
  }

  // ── LEADERBOARD ──
  case 'leaderboard':
  case 'lb':
  case 'top': {
    if (!s.leveling.enabled) return message.reply({ embeds: [errorEmbed('Levelsystem ist deaktiviert.')] });
    const top = getLeaderboard(guild.id);
    const medals = ['🥇','🥈','🥉'];
    const desc = top.map((e, i) => `${medals[i] || `**${i+1}.**`} <@${e.userId}> — Level **${e.level}** | ${formatNumber(e.xp)} XP`).join('\n') || 'Noch keine Einträge.';
    return message.reply({ embeds: [new EmbedBuilder().setColor('#FFD700')
      .setTitle(`🏆 Top 10 — ${guild.name}`)
      .setDescription(desc).setTimestamp()
    ]});
  }

  // ── XP ADMIN ──
  case 'xp': {
    if (!isAdmin) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const sub = args[0];
    const target = message.mentions.users.first();
    if (!target) return message.reply({ embeds: [errorEmbed('Nutzer erwähnen!')] });
    const data = getUserXP(guild.id, target.id);
    if (sub === 'add') { data.xp += parseInt(args[2]) || 0; data.level = calcLevel(data.xp); return message.reply({ embeds: [successEmbed(`${parseInt(args[2])} XP zu **${target.tag}** hinzugefügt.`)] }); }
    if (sub === 'set') { data.xp = parseInt(args[2]) || 0; data.level = calcLevel(data.xp); return message.reply({ embeds: [successEmbed(`XP von **${target.tag}** auf **${data.xp}** gesetzt.`)] }); }
    if (sub === 'reset') { db.xp.delete(`${guild.id}:${target.id}`); return message.reply({ embeds: [successEmbed(`XP von **${target.tag}** zurückgesetzt.`)] }); }
    break;
  }

  // ─── ECONOMY ──────────────────────────────────────────────

  // ── BALANCE ──
  case 'balance':
  case 'bal': {
    if (!s.economy.enabled) return message.reply({ embeds: [errorEmbed('Economy ist deaktiviert.')] });
    const target = message.mentions.users.first() || author;
    const eco = getEconomy(guild.id, target.id);
    return message.reply({ embeds: [new EmbedBuilder().setColor('#FFD700')
      .setTitle(`${s.economy.currencyEmoji} ${target.username}'s Konto`)
      .addFields(
        { name: '👜 Wallet', value: `${formatNumber(eco.balance)} ${s.economy.currencyEmoji}`, inline: true },
        { name: '🏦 Bank', value: `${formatNumber(eco.bank)} ${s.economy.currencyEmoji}`, inline: true },
        { name: '💎 Gesamt', value: `${formatNumber(eco.balance + eco.bank)} ${s.economy.currencyEmoji}`, inline: true },
      ).setTimestamp()
    ]});
  }

  // ── DAILY ──
  case 'daily': {
    if (!s.economy.enabled) return message.reply({ embeds: [errorEmbed('Economy ist deaktiviert.')] });
    const eco = getEconomy(guild.id, author.id);
    const now = Date.now();
    const cooldown = 24 * 60 * 60 * 1000;
    if (eco.lastDaily && now - eco.lastDaily < cooldown) {
      const remaining = cooldown - (now - eco.lastDaily);
      return message.reply({ embeds: [errorEmbed(`Daily bereits abgeholt! Verfügbar in **${formatTime(remaining)}**`)] });
    }
    eco.lastDaily = now;
    eco.balance += s.economy.dailyAmount;
    eco.totalEarned = (eco.totalEarned || 0) + s.economy.dailyAmount;
    return message.reply({ embeds: [successEmbed(`Du hast dein tägliches Geld abgeholt!\n+**${formatNumber(s.economy.dailyAmount)}** ${s.economy.currencyEmoji} | Guthaben: **${formatNumber(eco.balance)}** ${s.economy.currencyEmoji}`)] });
  }

  // ── WORK ──
  case 'work': {
    if (!s.economy.enabled) return message.reply({ embeds: [errorEmbed('Economy ist deaktiviert.')] });
    const eco = getEconomy(guild.id, author.id);
    const now = Date.now();
    const cooldown = 30 * 60 * 1000;
    if (eco.lastWork && now - eco.lastWork < cooldown) {
      const remaining = cooldown - (now - eco.lastWork);
      return message.reply({ embeds: [errorEmbed(`Noch ausgeruht arbeiten! Verfügbar in **${formatTime(remaining)}**`)] });
    }
    const earned = randomInt(s.economy.workMin, s.economy.workMax);
    const jobs = ['Programmierer','Lieferant','Streamer','YouTuber','Koch','Arzt','Anwalt','Designer','Lehrer','Fahrer'];
    const job = jobs[randomInt(0, jobs.length - 1)];
    eco.lastWork = now;
    eco.balance += earned;
    eco.totalEarned = (eco.totalEarned || 0) + earned;
    return message.reply({ embeds: [successEmbed(`Du hast als **${job}** gearbeitet!\n+**${formatNumber(earned)}** ${s.economy.currencyEmoji} | Guthaben: **${formatNumber(eco.balance)}** ${s.economy.currencyEmoji}`)] });
  }

  // ── DEPOSIT ──
  case 'deposit':
  case 'dep': {
    if (!s.economy.enabled) return message.reply({ embeds: [errorEmbed('Economy ist deaktiviert.')] });
    const eco = getEconomy(guild.id, author.id);
    const amount = args[0] === 'all' ? eco.balance : parseInt(args[0]);
    if (!amount || amount <= 0 || amount > eco.balance) return message.reply({ embeds: [errorEmbed(`Ungültiger Betrag. Guthaben: **${eco.balance}** ${s.economy.currencyEmoji}`)] });
    eco.balance -= amount; eco.bank += amount;
    return message.reply({ embeds: [successEmbed(`**${formatNumber(amount)}** ${s.economy.currencyEmoji} auf die Bank eingezahlt.`)] });
  }

  // ── WITHDRAW ──
  case 'withdraw':
  case 'with': {
    if (!s.economy.enabled) return message.reply({ embeds: [errorEmbed('Economy ist deaktiviert.')] });
    const eco = getEconomy(guild.id, author.id);
    const amount = args[0] === 'all' ? eco.bank : parseInt(args[0]);
    if (!amount || amount <= 0 || amount > eco.bank) return message.reply({ embeds: [errorEmbed(`Ungültiger Betrag. Bank: **${eco.bank}** ${s.economy.currencyEmoji}`)] });
    eco.bank -= amount; eco.balance += amount;
    return message.reply({ embeds: [successEmbed(`**${formatNumber(amount)}** ${s.economy.currencyEmoji} von der Bank abgehoben.`)] });
  }

  // ── ROB ──
  case 'rob': {
    if (!s.economy.enabled || !s.economy.robberyEnabled) return message.reply({ embeds: [errorEmbed('Raubüberfälle sind deaktiviert.')] });
    const target = message.mentions.members.first();
    if (!target || target.id === author.id) return message.reply({ embeds: [errorEmbed('Erwähne einen anderen Nutzer!')] });
    const robbEco = getEconomy(guild.id, author.id);
    const victEco = getEconomy(guild.id, target.id);
    if (victEco.balance < 100) return message.reply({ embeds: [errorEmbed('Das Opfer hat zu wenig Geld.')] });
    const success = Math.random() < 0.45;
    if (success) {
      const stolen = randomInt(50, Math.floor(victEco.balance * 0.3));
      robbEco.balance += stolen; victEco.balance -= stolen;
      return message.reply({ embeds: [successEmbed(`💰 Du hast **${target.user.username}** bestohlen! +${formatNumber(stolen)} ${s.economy.currencyEmoji}`)] });
    } else {
      const fine = randomInt(50, 200);
      robbEco.balance = Math.max(0, robbEco.balance - fine);
      return message.reply({ embeds: [errorEmbed(`👮 Du wurdest erwischt! -${fine} ${s.economy.currencyEmoji} Strafe.`)] });
    }
  }

  // ── SLOTS ──
  case 'slots': {
    if (!s.economy.enabled) return message.reply({ embeds: [errorEmbed('Economy ist deaktiviert.')] });
    const eco = getEconomy(guild.id, author.id);
    const bet = parseInt(args[0]);
    if (!bet || bet <= 0 || bet > eco.balance) return message.reply({ embeds: [errorEmbed(`Ungültiger Einsatz. Guthaben: **${eco.balance}** ${s.economy.currencyEmoji}`)] });
    const symbols = ['🍒','🍋','🍊','🍇','💎','7️⃣','🎰'];
    const reels = [symbols[randomInt(0,6)], symbols[randomInt(0,6)], symbols[randomInt(0,6)]];
    let winMsg = '';
    let multiplier = 0;
    if (reels[0] === reels[1] && reels[1] === reels[2]) {
      multiplier = reels[0] === '7️⃣' ? 10 : reels[0] === '💎' ? 5 : 3;
      winMsg = `🎉 JACKPOT! ×${multiplier}`;
    } else if (reels[0] === reels[1] || reels[1] === reels[2] || reels[0] === reels[2]) {
      multiplier = 1.5;
      winMsg = '✅ Zwei gleiche!';
    } else {
      winMsg = '❌ Verloren!';
      eco.balance -= bet;
    }
    if (multiplier > 0) {
      const won = Math.floor(bet * multiplier);
      eco.balance += won - bet;
      winMsg += ` +${formatNumber(won)} ${s.economy.currencyEmoji}`;
    }
    return message.reply({ embeds: [new EmbedBuilder().setColor(multiplier > 0 ? '#00ffcc' : '#ff2f7b')
      .setTitle('🎰 Slotmaschine')
      .setDescription(`**[ ${reels.join(' | ')} ]**\n\n${winMsg}`)
      .addFields({ name: 'Guthaben', value: `${formatNumber(eco.balance)} ${s.economy.currencyEmoji}`, inline: true })
    ]});
  }

  // ── COINFLIP ──
  case 'coinflip':
  case 'cf': {
    if (!s.economy.enabled) return message.reply({ embeds: [errorEmbed('Economy ist deaktiviert.')] });
    const eco = getEconomy(guild.id, author.id);
    const side = (args[0] || '').toLowerCase();
    const bet = parseInt(args[1]);
    if (!['kopf','zahl','k','z','heads','tails'].includes(side)) return message.reply({ embeds: [errorEmbed('Wähle `kopf` oder `zahl` und einen Einsatz: `!cf kopf 100`')] });
    if (!bet || bet <= 0 || bet > eco.balance) return message.reply({ embeds: [errorEmbed(`Ungültiger Einsatz.`)] });
    const result = Math.random() < 0.5 ? 'kopf' : 'zahl';
    const chose = ['kopf','k','heads'].includes(side) ? 'kopf' : 'zahl';
    const won = result === chose;
    eco.balance += won ? bet : -bet;
    return message.reply({ embeds: [new EmbedBuilder().setColor(won ? '#00ffcc' : '#ff2f7b')
      .setTitle(`🪙 Coinflip — ${result === 'kopf' ? '👑 Kopf' : '💰 Zahl'}`)
      .setDescription(`${won ? '✅ Gewonnen!' : '❌ Verloren!'} ${won ? '+' : '-'}**${formatNumber(bet)}** ${s.economy.currencyEmoji}`)
      .addFields({ name: 'Guthaben', value: `${formatNumber(eco.balance)} ${s.economy.currencyEmoji}`, inline: true })
    ]});
  }

  // ─── FUN ──────────────────────────────────────────────────

  // ── 8BALL ──
  case '8ball': {
    const q = args.join(' ');
    if (!q) return message.reply({ embeds: [errorEmbed('Stelle eine Frage: `!8ball Werde ich reich?`')] });
    const answers = ['Ja, definitiv! ✅','Es ist gewiss ✅','Höchstwahrscheinlich ✅','Ohne Zweifel ✅','Ja ✅','Sieht gut aus ✅','Eher nicht ❌','Sehr zweifelhaft ❌','Nein ❌','Auf keinen Fall ❌','Vielleicht 🤔','Nicht sicher 🤔','Frag später nochmal 🔮','Besser nicht darauf verlassen 🤔'];
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff')
      .setTitle('🎱 Magic 8-Ball')
      .addFields(
        { name: '❓ Frage', value: q, inline: false },
        { name: '🎱 Antwort', value: answers[randomInt(0, answers.length - 1)], inline: false }
      )
    ]});
  }

  // ── RPS ──
  case 'rps': {
    const choices = { schere: '✂️', stein: '🪨', papier: '📄' };
    const input = args[0]?.toLowerCase();
    if (!choices[input]) return message.reply({ embeds: [errorEmbed('Wähle `stein`, `schere` oder `papier`!')] });
    const botChoice = Object.keys(choices)[randomInt(0, 2)];
    const wins = { schere: 'papier', stein: 'schere', papier: 'stein' };
    const result = input === botChoice ? '🤝 Unentschieden!' : wins[input] === botChoice ? '🎉 Du gewinnst!' : '😈 Bot gewinnt!';
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff')
      .setTitle('✂️🪨📄 Schere-Stein-Papier')
      .setDescription(`Du: **${choices[input]}** vs Bot: **${choices[botChoice]}**\n\n**${result}**`)
    ]});
  }

  // ── DICE ──
  case 'dice':
  case 'würfel': {
    const sides = parseInt(args[0]) || 6;
    const rolls = Math.min(parseInt(args[1]) || 1, 10);
    const results = Array.from({ length: rolls }, () => randomInt(1, sides));
    const sum = results.reduce((a, b) => a + b, 0);
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff')
      .setTitle(`🎲 ${rolls}W${sides}`)
      .setDescription(`**Ergebnisse:** ${results.join(', ')}\n**Summe:** ${sum}`)
    ]});
  }

  // ── CHOOSE ──
  case 'choose':
  case 'wähle': {
    const options = args.join(' ').split('|').map(o => o.trim()).filter(Boolean);
    if (options.length < 2) return message.reply({ embeds: [errorEmbed('Trenne Optionen mit `|`: `!choose Pizza | Burger | Sushi`')] });
    const chosen = options[randomInt(0, options.length - 1)];
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff')
      .setTitle('🎯 Zufallswahl')
      .setDescription(`Aus **${options.length}** Optionen wähle ich:\n\n# ${chosen}`)
    ]});
  }

  // ── JOKE ──
  case 'joke':
  case 'witz': {
    const jokes = [
      'Was sagt ein Null zum anderen? O!',
      'Warum können Tauchen keine Fahrräder fahren? Weil sie immer tauchen!',
      'Was ist grün und steht vor der Tür? Ein Klopfsalat.',
      'Warum hat der Mathematiker seinen Garten begraben? Er wollte seine Wurzeln schützen.',
      'Was macht ein Clown im Büro? Stimmung!',
      'Warum ist der Computer ins Krankenhaus gegangen? Er hatte ein Virus!',
    ];
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff').setTitle('😂 Witz des Tages').setDescription(jokes[randomInt(0, jokes.length-1)])] });
  }

  // ── FACT ──
  case 'fact':
  case 'fakt': {
    const facts = [
      'Ein Oktopus hat drei Herzen. 🐙',
      'Honig wird nie schlecht — 3000 Jahre altes Honig aus Ägypten ist noch essbar. 🍯',
      'Die Großen Pyramiden von Gizeh sind älter als die Erfindung der Keilschrift. 🏛️',
      'Schmetterlinge schmecken mit ihren Füßen. 🦋',
      'Es gibt mehr mögliche Schachspiele als Atome im Universum. ♟️',
      'Cleopatra lebte zeitlich näher am Mond-Landing als an den Pyramiden. 🌙',
      'Ein Würfel, der immer die gleiche Zahl zeigt, ist mathematisch gesehen unfair. 🎲',
    ];
    return message.reply({ embeds: [new EmbedBuilder().setColor('#00ffcc').setTitle('🧠 Wusstest du schon?').setDescription(facts[randomInt(0, facts.length-1)])] });
  }

  // ── SAY ──
  case 'say': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const text = args.join(' ');
    if (!text) return;
    await message.delete().catch(() => {});
    await channel.send(text);
    break;
  }

  // ── MOCK ──
  case 'mock': {
    const text = args.join(' ');
    if (!text) return message.reply({ embeds: [errorEmbed('Text angeben!')] });
    const mocked = text.split('').map((c, i) => i % 2 === 0 ? c.toUpperCase() : c.toLowerCase()).join('');
    return message.reply(mocked);
  }

  // ── REVERSE ──
  case 'reverse':
  case 'umkehren': {
    const text = args.join(' ');
    if (!text) return message.reply({ embeds: [errorEmbed('Text angeben!')] });
    return message.reply(text.split('').reverse().join(''));
  }

  // ── EMOJIFY ──
  case 'emojify': {
    const text = args.join(' ').toLowerCase();
    const emojiMap = { a:'🇦',b:'🇧',c:'🇨',d:'🇩',e:'🇪',f:'🇫',g:'🇬',h:'🇭',i:'🇮',j:'🇯',k:'🇰',l:'🇱',m:'🇲',n:'🇳',o:'🇴',p:'🇵',q:'🇶',r:'🇷',s:'🇸',t:'🇹',u:'🇺',v:'🇻',w:'🇼',x:'🇽',y:'🇾',z:'🇿',' ':' ' };
    const result = text.split('').map(c => emojiMap[c] || c).join(' ');
    return message.reply(result.slice(0, 2000));
  }

  // ── CAT / DOG / FOX (API) ──
  case 'cat':
  case 'katze': {
    try {
      const res = await axios.get('https://api.thecatapi.com/v1/images/search');
      const embed = new EmbedBuilder().setColor('#ff9900').setTitle('🐱 Katze!').setImage(res.data[0].url);
      return message.reply({ embeds: [embed] });
    } catch { return message.reply({ embeds: [errorEmbed('Fehler beim Laden des Bildes.')] }); }
  }
  case 'dog':
  case 'hund': {
    try {
      const res = await axios.get('https://dog.ceo/api/breeds/image/random');
      const embed = new EmbedBuilder().setColor('#ff9900').setTitle('🐶 Hund!').setImage(res.data.message);
      return message.reply({ embeds: [embed] });
    } catch { return message.reply({ embeds: [errorEmbed('Fehler beim Laden des Bildes.')] }); }
  }
  case 'fox':
  case 'fuchs': {
    try {
      const res = await axios.get('https://randomfox.ca/floof/');
      const embed = new EmbedBuilder().setColor('#ff6600').setTitle('🦊 Fuchs!').setImage(res.data.image);
      return message.reply({ embeds: [embed] });
    } catch { return message.reply({ embeds: [errorEmbed('Fehler beim Laden des Bildes.')] }); }
  }

  // ─── UTILITY ──────────────────────────────────────────────

  // ── AFK ──
  case 'afk': {
    const reason = args.join(' ') || 'AFK';
    db.afk.set(`${guild.id}:${author.id}`, { reason, since: Date.now() });
    return message.reply({ embeds: [successEmbed(`💤 Du bist jetzt AFK: **${reason}**`)] });
  }

  // ── REMIND ──
  case 'remind':
  case 'erinnere': {
    const timeArg = args[0];
    const reminderText = args.slice(1).join(' ');
    if (!timeArg || !reminderText) return message.reply({ embeds: [errorEmbed('Syntax: `!remind 10m Kaffee machen`')] });
    const match = timeArg.match(/^(\d+)(s|m|h|d)$/);
    if (!match) return message.reply({ embeds: [errorEmbed('Ungültige Zeit. Beispiel: `10m`, `1h`')] });
    const multipliers = { s: 1000, m: 60000, h: 3600000, d: 86400000 };
    const ms = parseInt(match[1]) * multipliers[match[2]];
    const reminds = db.reminders.get(author.id) || [];
    reminds.push({ message: reminderText, time: Date.now() + ms, channelId: channel.id });
    db.reminders.set(author.id, reminds);
    return message.reply({ embeds: [successEmbed(`⏰ Erinnerung gesetzt für **${timeArg}**: ${reminderText}`)] });
  }

  // ── POLL ──
  case 'poll':
  case 'abstimmung': {
    const parts = args.join(' ').split('|').map(p => p.trim());
    const question = parts[0];
    const options = parts.slice(1);
    if (!question || options.length < 2) return message.reply({ embeds: [errorEmbed('Syntax: `!poll Frage | Option1 | Option2 | ...`')] });
    const optionEmojis = ['1️⃣','2️⃣','3️⃣','4️⃣','5️⃣'];
    const embed = new EmbedBuilder().setColor('#7b2fff')
      .setTitle(`📊 Umfrage: ${question}`)
      .setDescription(options.slice(0, 5).map((o, i) => `${optionEmojis[i]} ${o}`).join('\n'))
      .setFooter({ text: `Umfrage von ${author.tag}` })
      .setTimestamp();
    await message.delete().catch(() => {});
    const pollMsg = await channel.send({ embeds: [embed] });
    for (let i = 0; i < Math.min(options.length, 5); i++) await pollMsg.react(optionEmojis[i]);
    const pollData = { question, options: options.slice(0, 5), votes: {} };
    options.slice(0, 5).forEach((_, i) => pollData.votes[i] = new Set());
    db.polls.set(pollMsg.id, pollData);
    break;
  }

  // ── TAG ──
  case 'tag': {
    const sub = args[0];
    if (!sub) return message.reply({ embeds: [errorEmbed('Syntax: `!tag <name>` oder `!tag create/delete/list`')] });

    if (sub === 'list') {
      const tags = [...db.tags.keys()].filter(k => k.startsWith(guild.id + ':')).map(k => k.split(':')[1]);
      return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff').setTitle('🏷️ Tags').setDescription(tags.length ? tags.join(', ') : 'Keine Tags.')] });
    }

    if (sub === 'delete') {
      if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
      const name = args[1]?.toLowerCase();
      if (!name) return message.reply({ embeds: [errorEmbed('Name angeben!')] });
      db.tags.delete(`${guild.id}:${name}`);
      return message.reply({ embeds: [successEmbed(`Tag **${name}** gelöscht.`)] });
    }

    if (sub === 'create') {
      if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
      const name = args[1]?.toLowerCase();
      const content = args.slice(2).join(' ');
      if (!name || !content) return message.reply({ embeds: [errorEmbed('Syntax: `!tag create <name> <inhalt>`')] });
      db.tags.set(`${guild.id}:${name}`, content);
      return message.reply({ embeds: [successEmbed(`Tag **${name}** erstellt.`)] });
    }

    // Show tag
    const tagContent = db.tags.get(`${guild.id}:${sub}`);
    if (!tagContent) return message.reply({ embeds: [errorEmbed(`Tag **${sub}** existiert nicht.`)] });
    return message.reply(tagContent);
  }

  // ── GIVEAWAY ──
  case 'gstart': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const timeArg = args[0];
    const prize = args.slice(1).join(' ');
    if (!timeArg || !prize) return message.reply({ embeds: [errorEmbed('Syntax: `!gstart 24h iPhone 15 Pro`')] });
    const match = timeArg.match(/^(\d+)(m|h|d)$/);
    if (!match) return message.reply({ embeds: [errorEmbed('Ungültige Zeit!')] });
    const multipliers = { m: 60000, h: 3600000, d: 86400000 };
    const ms = parseInt(match[1]) * multipliers[match[2]];
    const endTime = Date.now() + ms;
    const embed = new EmbedBuilder().setColor('#FFD700')
      .setTitle('🎉 GIVEAWAY!')
      .setDescription(`**Preis:** ${prize}\n\n🎰 Klicke den Button um teilzunehmen!\n\n**Endet:** <t:${Math.floor(endTime/1000)}:R>`)
      .setFooter({ text: `Gestartet von ${author.tag}` }).setTimestamp();
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('🎉 Teilnehmen').setStyle(ButtonStyle.Primary).setCustomId('temp_id')
    );
    const gMsg = await channel.send({ embeds: [embed], components: [row] });
    // Update button with real ID
    row.components[0].setCustomId(`giveaway_join:${gMsg.id}`);
    await gMsg.edit({ components: [row] });
    db.giveaways.set(gMsg.id, { prize, endTime, hostId: author.id, guildId: guild.id, channelId: channel.id, entries: new Set() });
    return message.reply({ embeds: [successEmbed(`Giveaway für **${prize}** gestartet!`)] });
  }

  case 'greroll': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const msgId = args[0];
    const giveaway = db.giveaways.get(msgId);
    if (!giveaway || giveaway.entries.size === 0) return message.reply({ embeds: [errorEmbed('Giveaway nicht gefunden oder keine Teilnehmer.')] });
    const entries = [...giveaway.entries];
    const winner = entries[randomInt(0, entries.length - 1)];
    return message.reply({ embeds: [new EmbedBuilder().setColor('#FFD700').setTitle('🎉 Giveaway Reroll!').setDescription(`Neuer Gewinner: <@${winner}>!\n**Preis:** ${giveaway.prize}`)] });
  }

  // ── TICKET SETUP ──
  case 'ticket-setup': {
    if (!isAdmin) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const embed = new EmbedBuilder().setColor('#7b2fff')
      .setTitle('🎟️ Support Tickets')
      .setDescription('Klicke den Button um ein Ticket zu öffnen. Unser Team hilft dir so schnell wie möglich!\n\nBitte beschreibe dein Anliegen so genau wie möglich.');
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId(`ticket_create:${guild.id}`).setLabel('🎟️ Ticket öffnen').setStyle(ButtonStyle.Primary)
    );
    await channel.send({ embeds: [embed], components: [row] });
    return message.reply({ embeds: [successEmbed('Ticket-Panel erstellt!')] });
  }

  // ── REACTION ROLE SETUP ──
  case 'rr-setup': {
    if (!isAdmin) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    // !rr-setup <messageId> <emoji> <@role>
    const msgId = args[0];
    const emoji = args[1];
    const role = message.mentions.roles.first();
    if (!msgId || !emoji || !role) return message.reply({ embeds: [errorEmbed('Syntax: `!rr-setup <messageId> <emoji> <@role>`')] });
    const rrKey = `${guild.id}:${msgId}`;
    const map = db.reactionRoles.get(rrKey) || {};
    const emojiKey = emoji.replace(/<:|>/g, '').split(':')[1] || emoji;
    map[emojiKey] = role.id;
    db.reactionRoles.set(rrKey, map);
    try {
      const rrMsg = await channel.messages.fetch(msgId);
      await rrMsg.react(emoji);
    } catch {}
    return message.reply({ embeds: [successEmbed(`Reaction Role gesetzt: ${emoji} → ${role}`)] });
  }

  // ── EMBED CREATOR ──
  case 'embed': {
    if (!isMod) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const parts = args.join(' ').split('|').map(p => p.trim());
    if (parts.length < 2) return message.reply({ embeds: [errorEmbed('Syntax: `!embed Titel | Beschreibung | #farbe`')] });
    const embed = new EmbedBuilder()
      .setColor(parts[2] || '#7b2fff')
      .setTitle(parts[0])
      .setDescription(parts[1])
      .setTimestamp();
    await message.delete().catch(() => {});
    await channel.send({ embeds: [embed] });
    break;
  }

  // ── SERVER STATS ──
  case 'stats': {
    return message.reply({ embeds: [new EmbedBuilder().setColor('#00ffcc')
      .setTitle(`📊 ${guild.name} — Statistiken`)
      .addFields(
        { name: '👥 Mitglieder', value: `${guild.memberCount}`, inline: true },
        { name: '🤖 Bots', value: `${guild.members.cache.filter(m => m.user.bot).size}`, inline: true },
        { name: '💬 Text-Kanäle', value: `${guild.channels.cache.filter(c => c.type === ChannelType.GuildText).size}`, inline: true },
        { name: '🔊 Voice-Kanäle', value: `${guild.channels.cache.filter(c => c.type === ChannelType.GuildVoice).size}`, inline: true },
        { name: '🎭 Rollen', value: `${guild.roles.cache.size}`, inline: true },
        { name: '😀 Emojis', value: `${guild.emojis.cache.size}`, inline: true },
        { name: '🚀 Boost Level', value: `Level ${guild.premiumTier}`, inline: true },
        { name: '🚀 Boosts', value: `${guild.premiumSubscriptionCount || 0}`, inline: true },
      ).setTimestamp()
    ]});
  }

  // ── BANNER ──
  case 'banner': {
    const target = message.mentions.users.first() || author;
    const banner = target.bannerURL?.({ dynamic: true, size: 1024 });
    if (!banner) return message.reply({ embeds: [infoEmbed('Dieser Nutzer hat kein Banner.')] });
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff').setTitle(`🖼️ Banner von ${target.tag}`).setImage(banner)] });
  }

  // ── AVATAR ──
  case 'avatar':
  case 'pfp': {
    const target = message.mentions.users.first() || author;
    const av = target.displayAvatarURL({ dynamic: true, size: 1024 });
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('Als PNG öffnen').setStyle(ButtonStyle.Link).setURL(target.displayAvatarURL({ format: 'png', size: 1024 })),
      new ButtonBuilder().setLabel('Als GIF öffnen').setStyle(ButtonStyle.Link).setURL(av)
    );
    return message.reply({ embeds: [new EmbedBuilder().setColor('#7b2fff').setTitle(`🖼️ Avatar von ${target.tag}`).setImage(av)], components: [row] });
  }

  // ── STEAL EMOJI ──
  case 'steal-emoji':
  case 'emoji': {
    if (!isAdmin) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const emojiMatch = args[0]?.match(/<a?:(\w+):(\d+)>/);
    if (!emojiMatch) return message.reply({ embeds: [errorEmbed('Erwähne ein Emoji: `!steal-emoji <emoji>`')] });
    const [, emojiName, emojiId] = emojiMatch;
    const isAnimated = args[0].startsWith('<a:');
    const url = `https://cdn.discordapp.com/emojis/${emojiId}.${isAnimated ? 'gif' : 'png'}`;
    const newEmoji = await guild.emojis.create({ attachment: url, name: emojiName }).catch(() => null);
    if (!newEmoji) return message.reply({ embeds: [errorEmbed('Emoji konnte nicht hinzugefügt werden.')] });
    return message.reply({ embeds: [successEmbed(`Emoji ${newEmoji} (**${emojiName}**) wurde hinzugefügt!`)] });
  }

  // ── COUNTING CONTROL ──
  case 'counting-reset': {
    if (!isAdmin) return message.reply({ embeds: [errorEmbed('Keine Berechtigung!')] });
    const counting = db.counting.get(guild.id) || { current: 0, lastUserId: null };
    counting.current = 0; counting.lastUserId = null;
    db.counting.set(guild.id, counting);
    return message.reply({ embeds: [successEmbed('Zähler zurückgesetzt!')] });
  }

  default:
    // Unknown command — silently ignore
    break;
  }
}

// ─── LOG HELPER ───────────────────────────────────────────────
async function sendLog(guild, event, embed) {
  const s = getSettings(guild.id);
  if (!s.logs.enabled || !s.logs.channelId) return;
  if (!s.logs.events[event]) return;
  const ch = guild.channels.cache.get(s.logs.channelId);
  if (ch) await ch.send({ embeds: [embed] }).catch(() => {});
}

// ─── GIVEAWAY CHECKER ─────────────────────────────────────────
async function checkGiveaways() {
  const now = Date.now();
  for (const [msgId, giveaway] of db.giveaways.entries()) {
    if (now >= giveaway.endTime) {
      const guild = client.guilds.cache.get(giveaway.guildId);
      if (!guild) { db.giveaways.delete(msgId); continue; }
      const ch = guild.channels.cache.get(giveaway.channelId);
      if (!ch) { db.giveaways.delete(msgId); continue; }

      const entries = [...giveaway.entries];
      let result;
      if (entries.length === 0) {
        result = '❌ Keine Teilnehmer';
      } else {
        const winner = entries[randomInt(0, entries.length - 1)];
        result = `🎉 Gewinner: <@${winner}>!`;
        try { await ch.send({ content: `🎉 Glückwunsch <@${winner}>! Du hast **${giveaway.prize}** gewonnen!` }); } catch {}
      }

      try {
        const msg = await ch.messages.fetch(msgId);
        const embed = EmbedBuilder.from(msg.embeds[0])
          .setColor('#555555')
          .setTitle('🎉 Giveaway beendet!')
          .setDescription(`**Preis:** ${giveaway.prize}\n\n${result}\n\n**Teilnehmer:** ${entries.length}`);
        await msg.edit({ embeds: [embed], components: [] });
      } catch {}

      db.giveaways.delete(msgId);
    }
  }
}

// ─── REMINDER CHECKER ─────────────────────────────────────────
async function checkReminders() {
  const now = Date.now();
  for (const [userId, reminders] of db.reminders.entries()) {
    const due = reminders.filter(r => now >= r.time);
    if (due.length === 0) continue;

    for (const r of due) {
      try {
        const ch = client.channels.cache.get(r.channelId);
        if (ch) await ch.send({ content: `⏰ <@${userId}>, Erinnerung: **${r.message}**` });
      } catch {}
    }

    const remaining = reminders.filter(r => now < r.time);
    if (remaining.length === 0) db.reminders.delete(userId);
    else db.reminders.set(userId, remaining);
  }
}

// ═══════════════════════════════════════════════════════════════
//   W E B   D A S H B O A R D
// ═══════════════════════════════════════════════════════════════

const app = express();
app.use(express.json());
app.use(express.static('public'));
app.use(session({ secret: CONFIG.SESSION_SECRET, resave: false, saveUninitialized: false, cookie: { maxAge: 7 * 24 * 60 * 60 * 1000 } }));

const requireAuth = (req, res, next) => req.session.user ? next() : res.status(401).json({ error: 'Nicht angemeldet' });

app.get('/auth/login', (req, res) => {
  const params = new URLSearchParams({ client_id: CONFIG.CLIENT_ID, redirect_uri: CONFIG.REDIRECT_URI, response_type: 'code', scope: 'identify guilds' });
  res.redirect(`https://discord.com/api/oauth2/authorize?${params}`);
});

app.get('/auth/callback', async (req, res) => {
  try {
    const { code } = req.query;
    const tokenRes = await axios.post('https://discord.com/api/oauth2/token',
      new URLSearchParams({ client_id: CONFIG.CLIENT_ID, client_secret: CONFIG.CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: CONFIG.REDIRECT_URI }),
      { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
    );
    const { access_token } = tokenRes.data;
    const [userRes, guildsRes] = await Promise.all([
      axios.get('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${access_token}` } }),
      axios.get('https://discord.com/api/users/@me/guilds', { headers: { Authorization: `Bearer ${access_token}` } }),
    ]);
    req.session.user = userRes.data;
    req.session.guilds = guildsRes.data;
    res.redirect('/dashboard');
  } catch (err) {
    console.error('OAuth error:', err.message);
    res.redirect('/?error=auth_failed');
  }
});

app.get('/auth/logout', (req, res) => { req.session.destroy(); res.redirect('/'); });

app.get('/api/me', requireAuth, (req, res) => {
  const adminGuilds = req.session.guilds?.filter(g => (BigInt(g.permissions) & BigInt(0x8)) === BigInt(0x8));
  res.json({ user: req.session.user, guilds: adminGuilds });
});

app.get('/api/guilds/:id/settings', requireAuth, (req, res) => {
  const guild = req.session.guilds?.find(g => g.id === req.params.id);
  if (!guild) return res.status(403).json({ error: 'Kein Zugriff' });
  res.json(getSettings(req.params.id));
});

app.post('/api/guilds/:id/settings', requireAuth, (req, res) => {
  const guild = req.session.guilds?.find(g => g.id === req.params.id);
  if (!guild) return res.status(403).json({ error: 'Kein Zugriff' });
  const settings = getSettings(req.params.id);
  for (const [key, val] of Object.entries(req.body)) {
    if (settings[key]) Object.assign(settings[key], val);
  }
  res.json({ success: true });
});

app.get('/api/stats', (req, res) => {
  res.json({
    guilds: client.guilds.cache.size,
    users: client.guilds.cache.reduce((a, g) => a + g.memberCount, 0),
    ping: client.ws.ping,
    uptime: formatTime(client.uptime || 0),
    commands: 60,
  });
});

app.get('/dashboard', requireAuth, (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

app.listen(CONFIG.PORT, () => console.log(`🌐 Dashboard: http://localhost:${CONFIG.PORT}`));

// ─── START BOT ────────────────────────────────────────────────
client.login(CONFIG.BOT_TOKEN);
