const crypto = require('node:crypto');
const dnsPromises = require('node:dns/promises');

const MAX_ATTACHMENTS = 4;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_ATTACHMENT_BYTES = 50 * 1024 * 1024;

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const ALLOWED_VIDEO_MIMES = new Set(['video/mp4', 'video/quicktime', 'video/webm']);
const ALLOWED_ATTACHMENT_MIMES = new Set([...ALLOWED_IMAGE_MIMES, ...ALLOWED_VIDEO_MIMES]);
const BUG_CATEGORIES = new Set(['ui', 'places', 'people', 'drives', 'performance', 'crash', 'other']);
const BUG_SEVERITIES = new Set(['low', 'medium', 'high', 'critical']);

// Authoritative disposable / burner email domain blocklist
const DISPOSABLE_DOMAINS = new Set([
  '10mail.org', '10minutemail.co.uk', '10minutemail.com', '10minutemail.de', '10minutemail.net', '10minutemail.org',
  '10minutesmail.com', '10minmail.com', '20email.it', '20mail.in', '20minutemail.com', '20minutemail.it',
  '33mail.com', '3d-painting.com', '4warding.com', '5ymail.com', '6paq.com', 'anonaddy.com', 'anonaddy.me',
  'anonbox.net', 'anonymbox.com', 'antichef.com', 'binkmail.com', 'bobmail.info', 'bofthew.com', 'bouncr.com',
  'burnermail.io', 'byom.de', 'cachedot.net', 'centermail.com', 'chammy.info', 'cheatmail.de', 'cko.kr',
  'clrmail.com', 'cmail.net', 'cmail.org', 'coldemail.info', 'cool.fr.nf', 'courriel.fr.nf', 'crazymailing.com',
  'cubiclink.com', 'curryworld.de', 'cust.in', 'cuvox.de', 'dacoolest.com', 'dandikmail.com', 'dayrep.com',
  'dcemail.com', 'deadaddress.com', 'despam.it', 'devnullmail.com', 'dfgh.net', 'digitalsanctuary.com',
  'discard.email', 'discardmail.com', 'discardmail.de', 'disposable-email.ml', 'disposable.cf', 'disposable.ga',
  'disposable.ml', 'disposableaddress.com', 'disposableemailaddresses.com', 'disposableinbox.com', 'dispostable.com',
  'dodgeit.com', 'dodgit.com', 'donemail.ru', 'dontreg.com', 'dontsendmespam.de', 'drdrb.com', 'dropmail.me',
  'dudmail.com', 'dump-email.info', 'dumpandjunk.com', 'dumpmail.de', 'dumpyemail.com', 'e4ward.com',
  'easytrashmail.com', 'einrot.com', 'email60.com', 'emailias.com', 'emailinfive.com', 'emailmiser.com',
  'emailsensei.com', 'emailtemporario.com.br', 'emailwarden.com', 'emailxfer.com', 'emz.net', 'ephemail.net',
  'etranquil.com', 'etranquil.net', 'etranquil.org', 'explodemail.com', 'fake-mail.cf', 'fake-mail.ga',
  'fake-mail.ml', 'fakeinbox.com', 'fakeinformation.com', 'fakemail.fr', 'fakemailgenerator.com', 'fammix.com',
  'fastacura.com', 'fastchevy.com', 'fastchrysler.com', 'fastkawasaki.com', 'fastmazda.com', 'fastmitsubishi.com',
  'fastnissan.com', 'fastsubaru.com', 'fastsuzuki.com', 'fasttoyota.com', 'fastyamaha.com', 'filzmail.com',
  'fixmail.tk', 'fizmail.com', 'fleckens.hu', 'fr33mail.info', 'frapmail.com', 'fux0ringduh.com', 'garliclife.com',
  'get1mail.com', 'get2mail.fr', 'getairmail.com', 'getmails.eu', 'getnada.com', 'getonemail.com', 'giantmail.de',
  'girlsundertheinfluence.com', 'gishpuppy.com', 'gmial.com', 'gowikibooks.com', 'gowikicampus.com', 'gowikifilms.com',
  'great-host.in', 'greensloth.com', 'grr.la', 'guerrillamail.biz', 'guerrillamail.com', 'guerrillamail.de',
  'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamailblock.com', 'gustr.com',
  'harakirimail.com', 'hat-geld.de', 'hatespam.org', 'herp.in', 'hidemail.de', 'hidzz.com', 'hmamail.com',
  'hopemail.biz', 'hulapla.de', 'ieh-mail.de', 'imails.info', 'inbax.tk', 'inbox.si', 'inboxalias.com',
  'inboxclean.com', 'inboxclean.org', 'incognitomail.com', 'incognitomail.net', 'incognitomail.org', 'insorg-mail.info',
  'instant-mail.de', 'ip6.li', 'irish2me.com', 'iwi.net', 'jetable.com', 'jetable.fr.nf', 'jetable.net', 'jetable.org',
  'jnxjn.com', 'jourrapide.com', 'jsrsolutions.com', 'kasmail.com', 'kaspop.com', 'keepmymail.com', 'killmail.com',
  'killmail.net', 'kimsugi.com', 'klassmaster.com', 'klzlk.com', 'koszmail.pl', 'kurzepost.de', 'lawlita.com',
  'letthemeatspam.com', 'lhsdv.com', 'lifebyfood.com', 'link2mail.net', 'litedrop.com', 'lol.ovpn.to', 'lortemail.dk',
  'lr78.com', 'lroid.com', 'lukop.dk', 'm4ilweb.info', 'maboard.com', 'mail-temporaire.fr', 'mail.by', 'mail.mezimages.net',
  'mail2rss.org', 'mail333.com', 'mail4trash.com', 'mailbidon.com', 'mailblocks.com', 'mailcatch.com', 'maildrop.cc',
  'maileater.com', 'mailexpire.com', 'mailfa.tk', 'mailforspam.com', 'mailfreeonline.com', 'mailguard.me',
  'mailin8r.com', 'mailinater.com', 'mailinator.com', 'mailinator.net', 'mailinator.org', 'mailinator2.com',
  'mailincubator.com', 'mailismagic.com', 'mailmate.com', 'mailme.ir', 'mailme.lv', 'mailme24.com', 'mailmetrash.com',
  'mailmoat.com', 'mailms.com', 'mailnesia.com', 'mailnull.com', 'mailorg.org', 'mailpick.biz', 'mailproxsy.com',
  'mailquack.com', 'mailrock.biz', 'mailscrap.com', 'mailshell.com', 'mailsiphon.com', 'mailslite.com', 'mailtemp.info',
  'mailtothis.com', 'mailtrash.net', 'mailtv.net', 'mailtv.tv', 'mailzilla.com', 'makemetheking.com', 'manybrain.com',
  'mbx.cc', 'mega.zik.dj', 'meinspamschutz.de', 'meltmail.com', 'messagebeamer.de', 'mezimages.net', 'mierdamail.com',
  'mintemail.com', 'misterpinball.de', 'mohmal.com', 'moncourrier.fr.nf', 'monemail.fr.nf', 'monmail.fr.nf', 'monumentmail.com',
  'mt2009.com', 'mt2014.com', 'mycard.net.ua', 'mycleaninbox.net', 'mymail-in.net', 'mypacks.net', 'mypartyclip.de',
  'myphantomemail.com', 'mysamp.de', 'mytempemail.com', 'mytempmail.com', 'mytrashmail.com', 'nabuma.com', 'neomailbox.com',
  'nepwk.com', 'nervmich.net', 'nervtmich.net', 'netmails.com', 'netmails.net', 'netzidiot.de', 'neverbox.com',
  'nice-4u.com', 'nincsmail.hu', 'nnh.com', 'no-spam.ws', 'noblepioneer.com', 'nomail.pw', 'nomail.xl.cx', 'nomail2me.com',
  'nomorespamemails.com', 'nospam.ze.tc', 'nospam4.us', 'nospamfor.us', 'nospammail.net', 'notmailinator.com', 'nowhere.org',
  'nowmymail.com', 'nurfuerspam.de', 'nus.edu.sg', 'objectmail.com', 'obobbo.com', 'odnorazovoe.ru', 'oneoffemail.com',
  'onewaymail.com', 'onlatedotcom.info', 'online.ms', 'opayq.com', 'ordinaryamerican.net', 'otherinbox.com', 'ovpn.to',
  'owlpic.com', 'pancakemail.com', 'pimpedupmyspace.com', 'pjjkp.com', 'plexolan.de', 'poczta.onet.pl', 'politikerclub.de',
  'poofy.org', 'pookmail.com', 'privacy.net', 'privatdemail.net', 'proxymail.eu', 'prtnx.com', 'putthisinyourspamdatabase.com',
  'qq.com', 'quickinbox.com', 'rcpt.at', 'reallymymail.com', 'realtyalerts.ca', 'recode.me', 'recursor.net', 'regbypass.com',
  'rejectmail.com', 'reliable-mail.com', 'rhyta.com', 'rmqkr.net', 'royal.net', 'rtrtr.com', 's0ny.net', 'safe-mail.net',
  'safersignup.de', 'safetymail.info', 'safetypost.de', 'saynotospams.com', 'schafmail.de', 'schrott-email.de', 'secretemail.de',
  'secure-mail.biz', 'senseless-entertainment.com', 'services391.com', 'sharklasers.com', 'shieldemail.com', 'shiftmail.com',
  'shitmail.me', 'shitmail.org', 'shitware.nl', 'shmeriously.com', 'shortmail.net', 'sibmail.com', 'simplelogin.co',
  'simplelogin.com', 'simplelogin.fr', 'sinnlos-mail.de', 'slapsfromlastnight.com', 'slaskpost.se', 'smashmail.de', 'smellfear.com',
  'snakemail.com', 'sneakemail.com', 'sneakmail.de', 'snkmail.com', 'sofimail.com', 'sogetthis.com', 'soodonims.com', 'spam.la',
  'spam.su', 'spam4.me', 'spamail.de', 'spamarrest.com', 'spamavert.com', 'spambob.com', 'spambob.net', 'spambob.org',
  'spambog.com', 'spambog.de', 'spambog.ru', 'spambox.info', 'spambox.us', 'spamcannon.com', 'spamcannon.net', 'spamcero.com',
  'spamcon.org', 'spamcorptastic.com', 'spamcowboy.com', 'spamcowboy.net', 'spamcowboy.org', 'spamday.com', 'spamex.com',
  'spamfree.eu', 'spamfree24.com', 'spamfree24.de', 'spamfree24.eu', 'spamfree24.info', 'spamfree24.net', 'spamfree24.org',
  'spamgoes.in', 'spamgourmet.com', 'spamgourmet.net', 'spamgourmet.org', 'spamherelots.com', 'spamhereplease.com', 'spamhole.com',
  'spamify.com', 'spaml.com', 'spaml.de', 'spammotel.com', 'spamobox.com', 'spamoff.de', 'spamslicer.com', 'spamspot.com',
  'spamthis.co.uk', 'spamtroll.net', 'speed.1s.fr', 'spoofmail.de', 'stuffmail.de', 'super-auswahl.de', 'supergreatmail.com',
  'supermailer.jp', 'superrito.com', 'superstachel.de', 'suremail.info', 'talkinator.com', 'teewars.org', 'teleworm.com',
  'teleworm.us', 'temp-mail.com', 'temp-mail.de', 'temp-mail.io', 'temp-mail.org', 'temp-mail.ru', 'tempail.com',
  'tempalias.com', 'tempe-mail.com', 'tempemail.biz', 'tempemail.co.za', 'tempemail.com', 'tempemail.net', 'tempinbox.co.uk',
  'tempinbox.com', 'tempmail.co', 'tempmail.com', 'tempmail.de', 'tempmail.eu', 'tempmail.it', 'tempmail.net', 'tempmail.plus',
  'tempmail.us', 'tempmail2.com', 'tempmaildemo.com', 'tempmailer.com', 'tempmailer.de', 'tempomail.fr', 'temporarily.de',
  'temporarioemail.com.br', 'temporaryemail.net', 'temporaryemail.us', 'temporaryforwarding.com', 'temporaryinbox.com',
  'temporarymailaddress.com', 'tempthe.net', 'thankyou2010.com', 'thc.st', 'thelimestones.com', 'thisisnotmyrealemail.com',
  'thismail.net', 'throwam.com', 'throwawayemailaddress.com', 'throwawaymail.com', 'tilien.com', 'tittbit.in', 'tmail.ws',
  'tmailinator.com', 'toiea.com', 'tradermail.info', 'trash-amil.com', 'trash-mail.at', 'trash-mail.com', 'trash-mail.de',
  'trash2009.com', 'trashdevil.com', 'trashemail.de', 'trashmail.at', 'trashmail.com', 'trashmail.de', 'trashmail.me',
  'trashmail.net', 'trashmail.org', 'trashmailer.com', 'trashymail.com', 'trashymail.net', 'trbvm.com', 'trialmail.de',
  'turual.com', 'twinmail.de', 'tyldd.com', 'uggsrock.com', 'umail.net', 'uroid.com', 'us.af', 'venompen.com',
  'veryrealemail.com', 'viditag.com', 'viewcastmedia.com', 'viewcastmedia.net', 'viewcastmedia.org', 'vomoto.com',
  'vpn.st', 'vsimcard.com', 'vubby.com', 'wasteland.rfc822.org', 'webemail.me', 'weg-werf-email.de', 'wegwerf-emails.de',
  'wegwerfadresse.de', 'wegwerfemail.com', 'wegwerfemail.de', 'wegwerfmail.de', 'wegwerfmail.info', 'wegwerfmail.net',
  'wegwerfmail.org', 'wetrainbayarea.com', 'wetrainbayarea.org', 'wh4f.org', 'whatiaas.com', 'whyspam.me', 'willhackforfood.biz',
  'willselfdestruct.com', 'winemaven.info', 'wronghead.com', 'wuzup.net', 'wuzupmail.net', 'www.e4ward.com', 'www.mailinator.com',
  'xagloo.com', 'xemaps.com', 'xents.com', 'xmaily.com', 'xoxy.net', 'yep.it', 'yogamaven.com', 'yopmail.com',
  'yopmail.fr', 'yopmail.net', 'ypmail.webarnak.fr.eu.org', 'yuurok.com', 'zehnminutenmail.de', 'zippymail.info', 'zoemail.net',
  'zomg.info', 'guerrillamail.de', 'mail.tm', 'internxt.com', 'moakt.cc', 'moakt.co', 'inboxkitten.com', 'tmailor.com'
]);

// Remove false-positive major consumer / university domains if ever listed accidentally
for (const safe of ['qq.com', 'nus.edu.sg']) {
  DISPOSABLE_DOMAINS.delete(safe);
}

const DISPOSABLE_PATTERNS = [
  'tempmail', 'temp-mail', '10minut', '20minut', 'guerrillamail', 'mailinator', 'yopmail',
  'trashmail', 'throwaway', 'disposable', 'burnermail', 'fakeinbox', 'fakemail', 'sharklasers',
  'maildrop', 'dropmail', 'inboxkitten', 'tmailor', 'mintemail', 'mailnesia', 'mohmal',
];

const DISPOSABLE_MX_PATTERNS = [
  'mailinator', 'tempmail', 'temp-mail', 'guerrilla', 'sharklasers', 'yopmail',
  'trashmail', 'dispostable', 'maildrop', 'dropmail', 'mailnesia', 'getnada', 'mohmal', 'mail.tm',
];

function normalizeEmail(raw) {
  const trimmed = String(raw || '').trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0) return trimmed;
  let local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    const plus = local.indexOf('+');
    if (plus >= 0) local = local.slice(0, plus);
    local = local.replace(/\./g, '');
    return `${local}@gmail.com`;
  }
  return `${local}@${domain}`;
}

function isDisposableDomain(domain) {
  const parts = domain.toLowerCase().split('.');
  for (let i = 0; i < parts.length - 1; i++) {
    if (DISPOSABLE_DOMAINS.has(parts.slice(i).join('.'))) return true;
  }
  return DISPOSABLE_PATTERNS.some((p) => domain.includes(p));
}

async function validateEmailServer(email, dnsImpl) {
  const raw = String(email || '').trim().toLowerCase();
  if (!raw || raw.length > 254) {
    return { ok: false, reason: 'Please provide a valid email address.' };
  }
  const match = raw.match(/^([a-z0-9.!#$%&'*+/=?^_`{|}~-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i);
  if (!match) {
    return { ok: false, reason: 'Enter a valid email address (example@domain.com).' };
  }
  const local = match[1];
  const domain = match[2].toLowerCase();
  const tld = domain.split('.').pop() || '';
  if (local.length > 64 || tld.length < 2 || /^\d+$/.test(tld)) {
    return { ok: false, reason: 'Email domain format is invalid.' };
  }
  if (domain === 'localhost' || domain.endsWith('.local') || domain.endsWith('.internal')) {
    return { ok: false, reason: 'Local or internal email domains are not accepted.' };
  }
  if (isDisposableDomain(domain)) {
    return { ok: false, reason: 'Temporary / disposable emails are blocked. Please use a permanent personal or work email.' };
  }

  const resolver = dnsImpl || {
    resolveMx: (d) => dnsPromises.resolveMx(d),
    resolveA: (d) => dnsPromises.resolve4(d),
  };

  let mxHosts = [];
  try {
    const mx = await Promise.race([
      resolver.resolveMx(domain),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DNS_TIMEOUT')), 2500)),
    ]);
    if (Array.isArray(mx)) {
      mxHosts = mx
        .map((r) => String((r && r.exchange) || '').trim().toLowerCase())
        .filter((h) => h && h !== '.');
    }
  } catch {
    mxHosts = [];
  }

  if (mxHosts.length === 0) {
    // Fallback to A record per RFC 5321 when domain has no dedicated MX record
    try {
      const aRecords = await Promise.race([
        resolver.resolveA(domain),
        new Promise((_, reject) => setTimeout(() => reject(new Error('DNS_TIMEOUT')), 2000)),
      ]);
      if (!Array.isArray(aRecords) || aRecords.length === 0) {
        return { ok: false, reason: `Domain "${domain}" has no working mail server.` };
      }
    } catch {
      return { ok: false, reason: `Domain "${domain}" cannot receive email (no DNS MX/A record).` };
    }
  } else {
    const hitsTempMx = mxHosts.some((host) => DISPOSABLE_MX_PATTERNS.some((p) => host.includes(p)));
    if (hitsTempMx) {
      return { ok: false, reason: 'Email domain routes through a temporary/disposable mail provider.' };
    }
  }

  return {
    ok: true,
    canonicalEmail: normalizeEmail(raw),
    domain,
    mxHosts,
  };
}

function getSigningSecret(explicitSecret) {
  return (
    explicitSecret ||
    process.env.BUG_CHALLENGE_SECRET ||
    process.env.BLOB_READ_WRITE_TOKEN ||
    'fotosk-local-dev-challenge-key'
  );
}

function signHmac(secret, payloadStr) {
  return crypto.createHmac('sha256', getSigningSecret(secret)).update(payloadStr).digest('hex');
}

function createChallenge(secret, otpRequired = false, difficulty = 3) {
  const challengeId = crypto.randomUUID();
  const nonce = crypto.randomBytes(12).toString('hex');
  const expiresAt = Date.now() + 15 * 60 * 1000;
  const sig = signHmac(secret, `${challengeId}:${nonce}:${difficulty}:${expiresAt}:${otpRequired ? '1' : '0'}`);
  return { challengeId, nonce, difficulty, expiresAt, sig, otpRequired };
}

function verifyPowSync(nonce, solution, difficulty) {
  if (!nonce || !solution || typeof solution !== 'string') return false;
  const prefix = '0'.repeat(Math.max(1, Math.min(Number(difficulty) || 3, 6)));
  const digest = crypto.createHash('sha256').update(`${nonce}:${solution}`).digest('hex');
  return digest.startsWith(prefix);
}

function verifyChallengeSolution(secret, payload) {
  if (!payload || !payload.challengeId || !payload.nonce || !payload.sig || !payload.solution) {
    return { ok: false, reason: 'Missing verification challenge response.' };
  }
  const difficulty = Number(payload.difficulty);
  const expiresAt = Number(payload.expiresAt);
  if (!Number.isFinite(expiresAt) || Date.now() > expiresAt) {
    return { ok: false, reason: 'Verification challenge expired. Please retry.' };
  }
  const otpFlag = payload.otpRequired ? '1' : '0';
  const expectedSig = signHmac(
    secret,
    `${payload.challengeId}:${payload.nonce}:${difficulty}:${expiresAt}:${otpFlag}`
  );
  const a = Buffer.from(String(payload.sig));
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: 'Invalid verification challenge signature.' };
  }
  if (!verifyPowSync(payload.nonce, payload.solution, difficulty)) {
    return { ok: false, reason: 'Challenge proof-of-work solution did not match.' };
  }
  return { ok: true };
}

function createEmailVerifiedToken(secret, canonicalEmail) {
  const expiresAt = Date.now() + 30 * 60 * 1000;
  const emailHash = crypto.createHash('sha256').update(canonicalEmail).digest('hex');
  const sig = signHmac(secret, `verified:${emailHash}:${expiresAt}`);
  return { emailHash, expiresAt, sig };
}

function verifyEmailVerifiedToken(secret, token, canonicalEmail) {
  if (!token || !token.emailHash || !token.sig || !token.expiresAt) return false;
  if (Date.now() > Number(token.expiresAt)) return false;
  const emailHash = crypto.createHash('sha256').update(canonicalEmail).digest('hex');
  if (token.emailHash !== emailHash) return false;
  const expected = signHmac(secret, `verified:${emailHash}:${token.expiresAt}`);
  const a = Buffer.from(String(token.sig));
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function validateAttachmentMetaServer(files) {
  const list = Array.isArray(files) ? files : [];
  if (list.length > MAX_ATTACHMENTS) {
    return { ok: false, reason: `Maximum ${MAX_ATTACHMENTS} files allowed.` };
  }
  let total = 0;
  for (const f of list) {
    const mime = String((f && f.type) || '');
    const size = Number((f && f.size) || 0);
    if (!ALLOWED_ATTACHMENT_MIMES.has(mime)) {
      return { ok: false, reason: `Unsupported attachment type: ${mime || 'unknown'}` };
    }
    const maxForFile = ALLOWED_VIDEO_MIMES.has(mime) ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
    if (!Number.isFinite(size) || size <= 0 || size > maxForFile) {
      return { ok: false, reason: 'Attachment exceeds allowed file size.' };
    }
    total += size;
  }
  if (total > MAX_TOTAL_ATTACHMENT_BYTES) {
    return { ok: false, reason: 'Total attachment size exceeds 50 MB.' };
  }
  return { ok: true };
}

function validateBugFields(input) {
  const title = String((input && input.title) || '').trim();
  const description = String((input && input.description) || '').trim();
  const category = String((input && input.category) || '').trim();
  const severity = String((input && input.severity) || '').trim();
  if (title.length < 5 || title.length > 140) {
    return { ok: false, reason: 'Bug title must be 5–140 characters.' };
  }
  if (description.length < 15 || description.length > 5000) {
    return { ok: false, reason: 'Bug description must be 15–5000 characters.' };
  }
  if (!BUG_CATEGORIES.has(category)) return { ok: false, reason: 'Invalid category.' };
  if (!BUG_SEVERITIES.has(severity)) return { ok: false, reason: 'Invalid severity.' };
  return { ok: true, title, description, category, severity };
}

function sanitizeSafeFilename(name) {
  const base = String(name || 'attachment').split(/[\\/]/).pop() || 'attachment';
  return base.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'attachment';
}

function sanitizePublicBug(record) {
  const attachments = Array.isArray(record.attachments) ? record.attachments : [];
  const rawSummary = String(record.summary || record.description || '').trim();
  const shortSummary =
    rawSummary.length > 220 ? `${rawSummary.slice(0, 217).trimEnd()}...` : rawSummary;
  return {
    bugId: String(record.bugId || ''),
    title: String(record.title || ''),
    summary: shortSummary,
    category: BUG_CATEGORIES.has(record.category) ? record.category : 'other',
    severity: BUG_SEVERITIES.has(record.severity) ? record.severity : 'medium',
    status: ['open', 'investigating', 'fixed'].includes(record.status) ? record.status : 'open',
    appVersion: String(record.appVersion || 'unknown'),
    platform: String(record.platform || 'unknown'),
    attachmentCount: Number.isFinite(record.attachmentCount)
      ? Number(record.attachmentCount)
      : attachments.length,
    createdAt: String(record.createdAt || new Date().toISOString()),
  };
}

module.exports = {
  ALLOWED_ATTACHMENT_MIMES,
  MAX_ATTACHMENTS,
  MAX_TOTAL_ATTACHMENT_BYTES,
  DISPOSABLE_DOMAINS,
  normalizeEmail,
  isDisposableDomain,
  validateEmailServer,
  createChallenge,
  verifyPowSync,
  verifyChallengeSolution,
  createEmailVerifiedToken,
  verifyEmailVerifiedToken,
  validateAttachmentMetaServer,
  validateBugFields,
  sanitizeSafeFilename,
  sanitizePublicBug,
};
