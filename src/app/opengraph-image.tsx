import { ImageResponse } from "next/og";

export const runtime = "edge";
export const alt = "TheTool — Idea to App Pipeline";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "center",
          padding: "80px",
          background: "#0f0f0f",
          color: "#f5f5f0",
          fontFamily: "sans-serif",
        }}
      >
        <div style={{ fontSize: 28, color: "#5dd62c", fontWeight: 700 }}>
          thetool.megahent.cv
        </div>
        <div style={{ fontSize: 84, fontWeight: 800, lineHeight: 1.05, marginTop: 16 }}>
          TheTool
        </div>
        <div style={{ fontSize: 36, color: "#b8b8ae", marginTop: 20, maxWidth: 900 }}>
          Idea to app pipeline — trends, documentation, export packs for AI
          coding tools.
        </div>
      </div>
    ),
    size
  );
}
