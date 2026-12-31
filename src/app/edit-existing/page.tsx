"use client";
import { useState } from "react";
import { usePageTitle } from "@/lib/usePageTitle";
import { Card } from "@/components/ui";

export default function EditExistingPage() {
  usePageTitle("Edit Existing App");
  const [link, setLink] = useState("");
  const [repo, setRepo] = useState("");
  const [platform, setPlatform] = useState("PC Desktop");
  const [change, setChange] = useState("UI only");
  const [screens, setScreens] = useState("");
  const [keep, setKeep] = useState("Keep color and buttons");
  const pack = `# START_HERE_UI\n\nChange: ${change}\nPlatform: ${platform}\nApp link: ${link || "not given"}\nRepo: ${repo || "not given"}\nScreens: ${screens || "confirm from app map"}\nKeep: ${keep}\n\nRules: UI only means logic, database, auth and payments are forbidden to touch. Put this pack in ui-change/START_HERE_UI.md inside the repo. Never overwrite root START_HERE.md. Work on a branch, map each screen to its component file, test old features still work, report diff in REPORTS.md.\n\nPipeline: Import -> App Map -> Confirm platform/screens -> Stitch same platform -> Before/After -> UI pack -> Builder branch -> Verify logic untouched -> Approve -> Merge.\n`;
  function download() {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([pack], { type: "text/markdown" }));
    a.download = "START_HERE_UI.md";
    a.click();
  }
  const input = "w-full rounded-md border border-border bg-background px-3 py-2 text-sm";
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-4">
      <h1 className="font-serif text-3xl font-semibold">Edit Existing App</h1>
      <p className="text-sm text-muted-foreground">Its own pipeline: Import → App Map → Stitch same platform → UI pack → Verify. Link only = look and redesign. Repo/zip = safe code edit.</p>
      <Card label="Existing app">
        <div className="space-y-3">
          <input className={input} placeholder="App link https://..." value={link} onChange={(e) => setLink(e.target.value)} />
          <input className={input} placeholder="GitHub repo owner/name" value={repo} onChange={(e) => setRepo(e.target.value)} />
          <div className="grid gap-3 sm:grid-cols-2">
            <select className={input} value={platform} onChange={(e) => setPlatform(e.target.value)}>
              <option>PC Desktop</option><option>Android + iOS native</option><option>Web application</option><option>Tablet</option>
            </select>
            <select className={input} value={change} onChange={(e) => setChange(e.target.value)}>
              <option>UI only</option><option>Add feature</option><option>Fix bug</option><option>Add payment/auth</option>
            </select>
          </div>
          <input className={input} placeholder="Screens to refine, comma separated" value={screens} onChange={(e) => setScreens(e.target.value)} />
          <input className={input} placeholder="Keep color and buttons" value={keep} onChange={(e) => setKeep(e.target.value)} />
          <button className="btn-primary min-h-[44px] px-4 py-2 text-sm" onClick={download}>Download UI Change Pack start file</button>
          <pre className="whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">{pack}</pre>
        </div>
      </Card>
    </main>
  );
}
