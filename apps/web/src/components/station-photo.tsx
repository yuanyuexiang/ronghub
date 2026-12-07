"use client";

import { useState } from "react";

/** Show the authorized site photo from a submitted or approved station filing. */
export function StationPhoto({ id, name, className }: { id: number; name: string; className: string }) {
  const [state, setState] = useState<"loading" | "shown" | "missing">("loading");
  return (
    <figure className={`${className} ${state}`}>
      {state !== "missing" && (
        // eslint-disable-next-line @next/next/no-img-element -- authenticated attachment
        <img
          src={`/api/v1/map/stations/${id}/photo`}
          alt={`${name} 场站照片`}
          loading="lazy"
          onLoad={() => setState("shown")}
          onError={() => setState("missing")}
        />
      )}
      {state === "missing" && <figcaption className="muted">暂无场站照片</figcaption>}
    </figure>
  );
}
