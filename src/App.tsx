import { useEffect, useRef } from "react";
import { startGame } from "./game/engine.js";

const KEYS = [
  ["W / ↑", "Throttle"],
  ["S / ↓", "Brake (hold at standstill to stay put)"],
  ["A D / ← →", "Steer"],
  ["SPACE", "Handbrake"],
  ["SHIFT", "Boost / kickdown"],
  ["M", "Mute"],
];

export default function App() {
  const mount = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (mount.current) startGame(mount.current);
  }, []);

  return (
    <>
      <div ref={mount} />

      <div id="start">
        <h1>NACHTFAHRT&nbsp;'34</h1>
        <p>FOUR LANES · ONE WAY · AFTER MIDNIGHT</p>
        <div className="keys">
          {KEYS.map(([key, action]) => (
            <div key={key} className="contents">
              <b>{key}</b>
              <span>{action}</span>
            </div>
          ))}
        </div>
        <div id="go">CLICK TO DRIVE</div>
      </div>

      <div id="hud" />
      <div id="msg" />

      <div id="speedo" aria-label="Speed in kilometres per hour">
        <div id="stage">HIGHWAY</div>
        <div className="digits">
          <span className="ghost">888</span>
          <span id="kmh">0</span>
        </div>
        <div className="unit">KM/H</div>
        <div className="rpm">
          <div id="rpmbar" />
        </div>
      </div>

      <div id="touch">
        <div>
          <div data-k="KeyA">◀</div>
          <div data-k="KeyD">▶</div>
        </div>
        <div>
          <div data-k="ShiftLeft">BST</div>
          <div data-k="KeyS">BRK</div>
          <div data-k="KeyW">GAS</div>
        </div>
      </div>
    </>
  );
}
