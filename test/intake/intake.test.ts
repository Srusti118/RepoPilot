import { describe, expect, it } from "vitest";
import { fingerprint } from "../../src/intake/intake.js";

describe("fingerprint", () => {
  it("groups errors that differ only in ids and numbers", () => {
    const stack = "TypeError: x\n    at render (webpack:///src/Cart.tsx:10:5)\n    at node_modules/react/index.js:1:1";
    const a = fingerprint({ name: "TypeError", message: "Cannot read 'id' of order 123", stack });
    const b = fingerprint({ name: "TypeError", message: "Cannot read 'sku' of order 987", stack: stack.replace("10:5", "11:9") });
    const c = fingerprint({ name: "TypeError", message: "Cannot read 'id' of order 123", stack: stack.replace("render", "submit") });
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });

  const message = "Cannot read properties of undefined";
  const withStack = (...lines: string[]) => fingerprint({ name: "TypeError", message, stack: lines.join("\n") });
  const noFrame = fingerprint({ name: "TypeError", message });

  // The same crash as each browser reports it: thrown in `fn`, called from `onClick`.
  const browsers = {
    Chrome: (fn: string, file: string) =>
      withStack(
        `TypeError: ${message}`,
        `    at ${fn} (https://shop.example.com/static/js/${file}:2:48213)`,
        "    at onClick (https://shop.example.com/static/js/app.js:2:51177)",
      ),
    Firefox: (fn: string, file: string) =>
      withStack(
        `${fn}@https://shop.example.com/static/js/${file}:2:48213`,
        "onClick@https://shop.example.com/static/js/app.js:2:51177",
        "EventListener.handleEvent*listen@https://shop.example.com/static/js/app.js:2:900",
        "",
      ),
    Safari: (fn: string, file: string) =>
      withStack(
        `${fn}@https://shop.example.com/static/js/${file}:2:48213`,
        "onClick@https://shop.example.com/static/js/app.js:2:51177",
        "global code@https://shop.example.com/static/js/app.js:9:12",
      ),
  };

  describe.each(Object.entries(browsers))("%s stacks", (_browser, crash) => {
    it("separates different functions with the same message", () => {
      expect(crash("renderCart", "app.js")).not.toBe(crash("submitOrder", "app.js"));
      expect(crash("renderCart", "app.js")).not.toBe(noFrame);
    });

    it.each([
      ["webpack", "app.3f9a1c.js", "app.b07e42.js"],
      ["webpack chunks", "main.8f3b2c1d.chunk.js", "main.0aa94e7f.chunk.js"],
      ["Next.js", "page-0a1b2c3d4e5f6a7b.js", "page-9f8e7d6c5b4a3f2e.js"],
      ["Vite", "index-BX3k9_aZ.js", "index-D-7tQw2e.js"],
      ["esbuild", "chunk-7XKPQ2LM.js", "chunk-QN4ZB6TA.js"],
      ["hashed folders", "3f9a1c2d/app.js", "b07e42aa/app.js"],
      ["query strings", "app.js?v=1.4.0", "app.js?v=1.5.0"],
    ])("groups the same error across releases: %s", (_bundler, before, after) => {
      expect(crash("renderCart", before)).toBe(crash("renderCart", after));
    });

    it("keeps file names that only look like hashes", () => {
      expect(crash("init", "page-checkout.js")).not.toBe(crash("init", "page-settings.js"));
      expect(crash("init", "app.facade.js")).not.toBe(crash("init", "app.decade.js"));
      expect(crash("init", "cart.3f9a1c.js")).not.toBe(crash("init", "account.3f9a1c.js"));
    });
  });

  it("ignores the origin, so the same bundle on two hosts is one error", () => {
    expect(withStack("renderCart@https://shop.example.com/app.js:1:2")).toBe(withStack("renderCart@http://localhost:3000/app.js:7:9"));
  });

  it("skips node_modules and node: frames", () => {
    const app = "    at loadOrder (/srv/app/dist/orders.js:42:11)";
    const node = withStack(
      `TypeError: ${message}`,
      "    at node:internal/process/task_queues:105:5",
      "    at process.processTicksAndRejections (node:internal/process/task_queues:105:5)",
      "    at Layer.handle (/srv/app/node_modules/express/lib/router/layer.js:95:5)",
      app,
    );
    expect(node).toBe(withStack(app));
    expect(node).not.toBe(noFrame);

    const firefox = "renderCart@http://localhost:5173/src/Cart.tsx:10:5";
    expect(withStack("commit@http://localhost:5173/node_modules/.vite/deps/react-dom.js:1:2", firefox)).toBe(withStack(firefox));
    expect(withStack("    at next (/srv/app/node_modules/express/index.js:1:2)")).toBe(noFrame);
  });

  it("skips built-ins, which have no file", () => {
    const chrome = "    at parseCart (https://shop.example.com/app.js:1:2)";
    expect(withStack("    at JSON.parse (<anonymous>)", chrome)).toBe(withStack(chrome));
    expect(withStack("    at async Promise.all (index 0)", chrome)).toBe(withStack(chrome));
    const safari = "parseCart@https://shop.example.com/app.js:1:2";
    expect(withStack("parse@[native code]", safari)).toBe(withStack(safari));
  });

  it("reads anonymous functions", () => {
    const chrome = (file: string) => withStack(`TypeError: ${message}`, `    at https://shop.example.com/${file}:1:2`);
    const firefox = (file: string) => withStack(`@https://shop.example.com/${file}:1:2`);
    const safari = (file: string) => withStack(`https://shop.example.com/${file}:1:2`);
    for (const crash of [chrome, firefox, safari]) {
      expect(crash("cart.js")).not.toBe(crash("account.js"));
      expect(crash("pkg@1/cart.js")).not.toBe(crash("pkg@1/account.js"));
    }
  });

  it("reads async frames and eval'd code", () => {
    expect(withStack("    at async loadOrder (/srv/app/orders.js:4:1)")).toBe(withStack("    at loadOrder (/srv/app/orders.js:9:3)"));
    expect(withStack("async*loadOrder@https://shop.example.com/app.js:4:1")).toBe(withStack("loadOrder@https://shop.example.com/app.js:9:3"));
    expect(withStack("    at run (eval at load (https://shop.example.com/app.3f9a1c.js:1:2), <anonymous>:3:4)")).toBe(
      withStack("    at run (https://shop.example.com/app.b07e42.js:5:6)"),
    );
    expect(withStack("run@https://shop.example.com/app.js line 3 > eval:1:2")).toBe(withStack("run@https://shop.example.com/app.js:5:6"));
  });

  it("doesn't mistake the message in a V8 stack for a Firefox frame", () => {
    const frame = "    at send (/srv/app/mail.js:3:1)";
    expect(withStack("Error: no route to bob@mail.example.com:25:1", frame)).toBe(withStack(frame));
  });
});
