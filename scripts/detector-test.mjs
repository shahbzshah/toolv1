import {
  detectDecisions,
  valueAgreesWithLock,
  techMentionsIn,
  ENGINE_TO_CANONICAL,
} from "../src/lib/decisions.ts";

const LOCK = {
  database: "Supabase (PostgreSQL)",
  frontend: "React Native + Expo",
  backend: "Supabase",
  auth: "Email + password (JWT)",
  speech: "Cloud STT/TTS (Google Cloud)",
  sync: "Offline-first with outbox + last-write-wins",
  hosting: "EAS",
};
let fails = 0;
const check = (name, cond) => { console.log((cond ? "PASS" : "FAIL") + " " + name); if (!cond) fails++; };
const vals = (docs, key) => detectDecisions(docs, LOCK).find(d => d.key === key)?.values ?? [];
const hasConflict = (docs, key) => detectDecisions(docs, LOCK).find(d => d.key === key)?.conflict ?? false;

// 1. TECHNICAL_SPEC override bullet — Firebase/AWS must NOT count
const techSpec = [{ kind: "TECHNICAL_SPEC", content: `The Stitch design mentions "Firebase/AWS" for backup, but the **LOCKED TECH STACK** mandates **Supabase**. Supabase (Postgres) will be the canonical cloud backup provider.` }];
check("1a override bullet: backend has no Firebase", !vals(techSpec, "backend").includes("Firebase"));
check("1b override bullet: backend has Supabase", vals(techSpec, "backend").includes("Supabase"));
check("1c override bullet: no backend conflict", !hasConflict(techSpec, "backend"));

// 2. ARCHITECTURE speech lines — Google Cloud must NOT count as hosting
const arch = [{ kind: "ARCHITECTURE", content: `- **Speech Services:** Google Cloud STT/TTS\n2. Audio is captured and sent to **Google Cloud STT**.\n- **Google Cloud:** Provides the speech-to-text (STT) and text-to-speech (TTS) engines for hands-free journaling.\n|-- [ Google Cloud (STT/TTS) ]` }];
check("2a speech lines: hosting has no Google Cloud", !vals(arch, "hosting").includes("Google Cloud"));
check("2b speech lines: speech has Google Cloud", vals(arch, "speech").includes("Cloud STT/TTS (Google Cloud)"));
check("2c speech lines: no hosting conflict", !hasConflict(arch, "hosting"));

// 3. UI transcription — Firebase/AWS MUST still count (no override on the line)
const ui = [{ kind: "UI", content: `- **Cloud Vault Section**: AWS S3 + Firebase status, AES-256 GCM encryption confirmation, and "Last automated backup" timestamp.\n| Automatic background sync (Firebase/AWS) | Data Management & Sync Settings | ✅ |` }];
check("3a transcription: backend still has Firebase", vals(ui, "backend").includes("Firebase"));
check("3b transcription: hosting still has AWS", vals(ui, "hosting").includes("AWS"));
check("3c transcription: backend conflict true", hasConflict(ui, "backend"));

// 4. TECHNICAL_SPEC speech table row
const row = [{ kind: "TECHNICAL_SPEC", content: `| **Google Cloud STT/TTS** | Voice Journaling | Cloud-based speech-to-text for rapid psychology logging. |` }];
check("4a speech row: hosting has no Google Cloud", !vals(row, "hosting").includes("Google Cloud"));
check("4b speech row: speech has Google Cloud", vals(row, "speech").includes("Cloud STT/TTS (Google Cloud)"));

// 5. "Rendering" is not the host Render
const rendering = [{ kind: "TECHNICAL_SPEC", content: `| **Chart.js / MPAndroidChart** | Visualizations | Rendering equity curves and PnL distributions. |` }];
check("5 rendering word: hosting has no Render", !vals(rendering, "hosting").includes("Render"));

// 6. Genuine disagreement still flags
const stale = [{ kind: "RULES", content: `Backend: Firebase.\nHosting: deployed on Render.` }];
check("6a stale claim: backend has Firebase", vals(stale, "backend").includes("Firebase"));
check("6b stale claim: hosting has Render", vals(stale, "hosting").includes("Render"));
check("6c stale claim: backend conflict true", hasConflict(stale, "backend"));
check("6d stale claim: hosting conflict true", hasConflict(stale, "hosting"));

// 7. Layer/alias agreement
check("7a SQLite as the primary database disagrees with a Supabase lock", !valueAgreesWithLock("database", "SQLite", "Supabase (PostgreSQL)"));
check("7a2 SQLite agrees with a SQLite lock", valueAgreesWithLock("database", "SQLite", "SQLite"));
check("7b React agrees with React Native lock", valueAgreesWithLock("frontend", "React", "React Native + Expo"));
check("7c Express agrees with Supabase lock", valueAgreesWithLock("backend", "Node.js + Express", "Supabase"));
check("7d unspecified speech agrees with Google lock", valueAgreesWithLock("speech", "Cloud STT/TTS (unspecified provider)", "Cloud STT/TTS (Google Cloud)"));
check("7e Firebase disagrees with Supabase lock", !valueAgreesWithLock("backend", "Firebase", "Supabase"));
check("7f Next.js disagrees with React Native lock", !valueAgreesWithLock("frontend", "Next.js", "React Native + Expo"));

// 8. "Design label still says" note — quoted label text, not a claim
const note = [{ kind: "UI", content: `- **Cloud Vault**: Backup status (Supabase — the design label still says AWS S3 + Firebase) with last backup timestamp.` }];
check("8a design-label note: backend has no Firebase", !vals(note, "backend").includes("Firebase"));
check("8b design-label note: hosting has no AWS", !vals(note, "hosting").includes("AWS"));
check("8c design-label note: backend has Supabase", vals(note, "backend").includes("Supabase"));
check("8d design-label note: no backend conflict", !hasConflict(note, "backend"));
check("8e design-label note: no hosting conflict", !hasConflict(note, "hosting"));
// 8f. Same names WITHOUT the note still flag (the original transcription)
const plain = [{ kind: "UI", content: `- **Cloud Vault**: Backup status (AWS S3 + Firebase) with last backup timestamp.` }];
check("8f bare transcription: backend still has Firebase", vals(plain, "backend").includes("Firebase"));
check("8g bare transcription: hosting still has AWS", vals(plain, "hosting").includes("AWS"));

// 9. Speech N/A lock — a non-voice app locks speech as None and negated
//    speech mentions (docs saying the app has no speech feature) are excused.
const NO_VOICE_LOCK = { ...LOCK, speech: "None — no voice feature" };
const noVoiceDoc = [{ kind: "PRD", content: `Speech: none — no voice feature in this app.\n- Speech-to-text is not included in v1.\n- No speech-to-text or voice commands are planned.\n- Google Cloud STT/TTS is not used in this app.` }];
const speechDet = (docs, lock) => detectDecisions(docs, lock).find(d => d.key === "speech");
check("9a N/A speech lock + negated speech lines → no speech claim", speechDet(noVoiceDoc, NO_VOICE_LOCK) === undefined);
const realSpeech = [{ kind: "ARCHITECTURE", content: "Audio is streamed to Google Cloud STT/TTS for transcription." }];
const speechConflict = speechDet(realSpeech, NO_VOICE_LOCK);
check("9b a doc that genuinely names speech still conflicts with the N/A lock", !!speechConflict && speechConflict.values.includes("Cloud STT/TTS (Google Cloud)") && speechConflict.conflict);
check("9c no-voice lock never agrees with a cloud or on-device speech value", !valueAgreesWithLock("speech", "Cloud STT/TTS (Google Cloud)", "None — no voice feature") && !valueAgreesWithLock("speech", "On-device STT/TTS", "None — no voice feature"));

// 10. Rejected alternatives / comparisons are not stack claims (R3-T3).
const altDoc = [{
  kind: "ARCHITECTURE",
  content: `## Stack\nReact Native + Expo, Supabase (PostgreSQL).\n\n## Rejected alternatives\n- Flutter — single codebase was not worth the rewrite\n- MongoDB — no relational constraints\n- Node.js + Express — Supabase provides the API layer\n\n## Notes\nAll data is stored with Supabase.`,
}];
check("10a rejected-alternatives section: no Flutter frontend claim", !vals(altDoc, "frontend").includes("Flutter"));
check("10b rejected-alternatives section: no MongoDB database claim", !vals(altDoc, "database").includes("MongoDB"));
check("10c rejected-alternatives section: no Node.js + Express backend claim", !vals(altDoc, "backend").includes("Node.js + Express"));
check("10d rejected-alternatives section: no conflicts", !hasConflict(altDoc, "frontend") && !hasConflict(altDoc, "database") && !hasConflict(altDoc, "backend"));
const comparisons = [{ kind: "TECHNICAL_SPEC", content: [
  "Flutter was rejected in favour of React Native + Expo.",
  "MongoDB is not used; PostgreSQL (via Supabase) stores all data.",
  "Node.js + Express is not needed — Supabase Edge Functions provide the API.",
  "Instead of MongoDB, the app uses PostgreSQL.",
  "Compared to Flutter, React Native + Expo reuses TypeScript skills.",
  "Alternatives considered: Flutter, MongoDB, Node.js + Express.",
].join("\n") }];
check("10e comparison / negation sentences add no Flutter value", !vals(comparisons, "frontend").includes("Flutter"));
check("10f comparison / negation sentences add no MongoDB value", !vals(comparisons, "database").includes("MongoDB"));
check("10g comparison / negation sentences add no Node.js + Express value", !vals(comparisons, "backend").includes("Node.js + Express"));
// Genuine proposals still flag.
const genuine = [{ kind: "ARCHITECTURE", content: "## Chosen stack\n- Frontend: Flutter\n- Database: MongoDB\n- Backend: Node.js + Express\n" }];
check("10h genuine Flutter proposal still flags", vals(genuine, "frontend").includes("Flutter") && hasConflict(genuine, "frontend"));
check("10i genuine MongoDB proposal still flags", vals(genuine, "database").includes("MongoDB") && hasConflict(genuine, "database"));
check("10j genuine Node.js + Express proposal still counted", vals(genuine, "backend").includes("Node.js + Express"));
// Same dismissal rule for the consistency audit's engine extraction.
const engines = techMentionsIn(`## Rejected alternatives\n- MongoDB — rejected\n\n## Database\nPostgreSQL via Supabase.\nMongoDB is not used.`, ENGINE_TO_CANONICAL);
check("10k engine extraction ignores rejected MongoDB", engines.has("PostgreSQL") && !engines.has("MongoDB"));

// 11. Offline-first SQLite local cache is not a database contradiction
//     (R4-T2): PostgreSQL (Supabase) + SQLite local/on-device store is one
//     architecture; only SQLite claimed as the primary/cloud database flags.
const offlineCombo = [{ kind: "TECHNICAL_SPEC", content: "PostgreSQL (Supabase) is the cloud database; SQLite is the on-device local cache synced through the outbox." }];
check("11a offline combo: no SQLite database value", !vals(offlineCombo, "database").includes("SQLite"));
check("11b offline combo: PostgreSQL counted, no conflict", vals(offlineCombo, "database").some((v) => /postgres/i.test(v)) && !hasConflict(offlineCombo, "database"));
check("11c SQLite local cache line alone adds no database claim", detectDecisions([{ kind: "ARCHITECTURE", content: "Local persistence uses an SQLite cache for offline reads only." }], LOCK).every((d) => d.key !== "database"));
const primarySqlite = [{ kind: "ARCHITECTURE", content: "The app uses SQLite as the primary database." }];
check("11d SQLite as the primary database still flags", vals(primarySqlite, "database").includes("SQLite") && hasConflict(primarySqlite, "database"));
const cloudSqlite = [{ kind: "ARCHITECTURE", content: "The cloud database is SQLite." }];
check("11e SQLite as the cloud database still flags", vals(cloudSqlite, "database").includes("SQLite") && hasConflict(cloudSqlite, "database"));
check("11f engine extraction keeps PostgreSQL and drops local SQLite", (() => {
  const eng = techMentionsIn("PostgreSQL (Supabase) cloud store + SQLite on-device local cache.", ENGINE_TO_CANONICAL);
  return eng.has("PostgreSQL") && !eng.has("SQLite");
})());
check("11g engine extraction keeps primary SQLite", techMentionsIn("SQLite is the primary database.", ENGINE_TO_CANONICAL).has("SQLite"));

// 12. Speech locked None: N/A / none / negated / rejected mentions are not
//     claims; a stale doc proposing on-device STT still flags for Fix (R4-T2).
const noSpeechDocs = [{ kind: "ARCHITECTURE", content: [
  "Speech-to-text: N/A",
  "On-device STT: none",
  "STT/TTS: not applicable",
  "Speech-to-text is not a feature of this app.",
  "No speech-to-text or voice feature is included.",
  "On-device STT was rejected for v1.",
].join("\n") }];
check("12a speech N/A / none / rejected mentions add no speech claim under the None lock", speechDet(noSpeechDocs, NO_VOICE_LOCK) === undefined);
const staleSpeech = [{ kind: "ARCHITECTURE", content: "Voice capture uses on-device STT for transcription." }];
const staleDet = speechDet(staleSpeech, NO_VOICE_LOCK);
check("12b a stale doc genuinely proposing on-device STT still flags", !!staleDet && staleDet.values.includes("On-device STT/TTS") && staleDet.conflict && staleDet.valueSources["On-device STT/TTS"]?.includes("ARCHITECTURE"));

console.log(fails === 0 ? "ALL PASS" : fails + " FAILURES");
process.exit(fails === 0 ? 0 : 1);
