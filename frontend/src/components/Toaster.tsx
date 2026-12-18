import { useEffect, useState } from "react";
import { onToast } from "../hooks";

interface Item {
  id: number;
  message: string;
}

export function Toaster() {
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    let counter = 0;
    return onToast((message) => {
      const id = ++counter;
      setItems((prev) => [...prev.slice(-2), { id, message }]);
      window.setTimeout(() => {
        setItems((prev) => prev.filter((it) => it.id !== id));
      }, 2400);
    });
  }, []);
  if (!items.length) return null;
  return (
    <div className="toaster" role="status" aria-live="polite">
      {items.map((it) => (
        <div key={it.id} className="toast">
          {it.message}
        </div>
      ))}
    </div>
  );
}
