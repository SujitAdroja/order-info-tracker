import { ImageResponse } from "next/og";

/** The picture shown when a KeepTrack link is shared (1200×630). */
export const alt =
  "KeepTrack: every order tracked, every return deadline remembered.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpenGraphImage() {
  const chip = (text: string) => (
    <div
      style={{
        display: "flex",
        padding: "10px 22px",
        borderRadius: 999,
        background: "rgba(255,255,255,0.12)",
        color: "#d8efe8",
        fontSize: 26,
      }}
    >
      {text}
    </div>
  );
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "72px 80px",
        background:
          "linear-gradient(135deg, #0f4d44 0%, #14665a 60%, #1d7f70 100%)",
        color: "white",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 16 }}>
        <div
          style={{
            display: "flex",
            width: 18,
            height: 18,
            borderRadius: 999,
            background: "#f0b84a",
          }}
        />
        <div style={{ display: "flex", fontSize: 34, fontWeight: 600 }}>
          KeepTrack
        </div>
      </div>
      <div style={{ display: "flex", flexDirection: "column", gap: 24 }}>
        <div
          style={{
            display: "flex",
            fontSize: 76,
            fontWeight: 700,
            lineHeight: 1.05,
            letterSpacing: -2,
            maxWidth: 980,
          }}
        >
          Every order tracked. Every return deadline remembered.
        </div>
        <div style={{ display: "flex", fontSize: 30, color: "#cfe9e1" }}>
          Reminders before the return window closes. Free.
        </div>
      </div>
      <div style={{ display: "flex", gap: 14 }}>
        {chip("Import from Gmail")}
        {chip("Forward emails")}
        {chip("Share a screenshot")}
      </div>
    </div>,
    size,
  );
}
