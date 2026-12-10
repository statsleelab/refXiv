"use client"; // Error boundaries must be Client Components

// Replaces the root layout when the layout itself fails, so it brings its own document and styles.
export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "#faf9f6",
          color: "#14161a",
          fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        }}
      >
        <title>Something went wrong | RefXiv</title>
        <main role="alert" style={{ maxWidth: "520px", padding: "24px", textAlign: "center" }}>
          <h1 style={{ fontSize: "26px", margin: "0 0 10px" }}>RefXiv could not load</h1>
          <p style={{ margin: "0 0 18px", color: "#4e5562", lineHeight: 1.6 }}>
            The problem is on our side. Please try again in a moment.
          </p>
          <button
            type="button"
            onClick={() => retry()}
            style={{
              background: "#1b3b6f",
              color: "#fff",
              border: "none",
              borderRadius: "4px",
              padding: "10px 18px",
              fontSize: "14px",
              cursor: "pointer",
            }}
          >
            Try again
          </button>
        </main>
      </body>
    </html>
  );
}
