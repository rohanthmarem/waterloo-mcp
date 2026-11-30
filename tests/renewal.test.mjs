import test from "node:test";
import assert from "node:assert/strict";
import {
  credentialLedger,
  renewWithFallback,
  safeReason,
} from "../src/renewal.mjs";

test("a failed saved-cookie renewal retries once in a fresh browser", async () => {
  const calls = [];
  const reported = [];
  const result = await renewWithFallback({
    fresh: false,
    attempt: async (fresh) => {
      calls.push(fresh);
      if (!fresh) throw new Error("Sign-in continuation timed out");
      return "renewed";
    },
    settle: async () => calls.push("settled"),
    report: (error) => reported.push(error.message),
  });
  assert.equal(result, "renewed");
  assert.deepEqual(calls, [false, "settled", true]);
  assert.deepEqual(reported, ["Sign-in continuation timed out"]);
});

test("a successful saved-cookie renewal does not start a fresh browser", async () => {
  const calls = [];
  await renewWithFallback({
    fresh: false,
    attempt: async (fresh) => calls.push(fresh),
    settle: () => assert.fail("nothing to settle"),
    report: () => assert.fail("nothing to report"),
  });
  assert.deepEqual(calls, [false]);
});

test("a fresh renewal that fails is not retried", async () => {
  const calls = [];
  await assert.rejects(
    renewWithFallback({
      fresh: true,
      attempt: async (fresh) => {
        calls.push(fresh);
        throw new Error("No authenticator assertion observed.");
      },
      settle: () => assert.fail("no retry settle"),
      report: () => assert.fail("no retry report"),
    }),
    /No authenticator assertion observed/,
  );
  assert.deepEqual(calls, [true]);
});

test("the fresh retry's failure is the one surfaced", async () => {
  await assert.rejects(
    renewWithFallback({
      fresh: false,
      attempt: async (fresh) => {
        throw new Error(fresh ? "second" : "first");
      },
      settle: async () => {},
      report: () => {},
    }),
    /second/,
  );
});

test("failures that could desync the authenticator or account are never retried", async () => {
  for (const message of [
    "State persistence failed; do not treat this run as successful.",
    "Credential persistence failed.",
    "Wrong Waterloo account",
    "Unexpected password destination.",
  ]) {
    const calls = [];
    await assert.rejects(
      renewWithFallback({
        fresh: false,
        attempt: async (fresh) => {
          calls.push(fresh);
          throw new Error(message);
        },
        settle: async () => {},
        report: () => {},
      }),
    );
    assert.deepEqual(calls, [false], message);
  }
});

test("renewal reasons hide URLs, query strings, secrets and multi-line logs", () => {
  const reason = safeReason(
    new Error(
      'page.goto: net::ERR at https://adfs.uwaterloo.ca/x?code=abc hunter22pw tail ?sid=1\nCall log:\n fill("hunter22pw")',
    ),
    ["hunter22pw"],
  );
  assert.equal(reason, "page.goto: net::ERR at <url> <redacted> tail <query>");
  assert.ok(!reason.includes("hunter22pw"));
  assert.ok(!reason.includes("Call log"));
  assert.equal(safeReason(new Error("x".repeat(999))).length, 300);
  assert.equal(safeReason(undefined), "unknown");
});

test("a failed credential write from the first attempt cancels the fresh retry", async () => {
  const calls = [];
  await assert.rejects(
    renewWithFallback({
      fresh: false,
      attempt: async (fresh) => {
        calls.push(fresh);
        throw new Error("API request did not return successful JSON.");
      },
      settle: async () => {
        throw new Error("Credential persistence failed.");
      },
      report: () => assert.fail("must not report a retry"),
    }),
    /Credential persistence failed/,
  );
  assert.deepEqual(calls, [false]);
});

test("the fresh retry loads the counter advanced by the failed first attempt", async () => {
  const ledger = credentialLedger([
    {
      credentialId: "duo",
      rpId: "uwaterloo.login.duosecurity.com",
      privateKey: "secret-key",
      signCount: 41,
    },
  ]);
  const loaded = [];
  await renewWithFallback({
    fresh: false,
    attempt: async (fresh) => {
      const [credential] = ledger.current();
      loaded.push(credential.signCount);
      if (!fresh) {
        ledger.record({
          credentialId: "duo",
          signCount: credential.signCount + 1,
        });
        throw new Error("API request did not return successful JSON.");
      }
    },
    settle: async () => {},
    report: () => {},
  });
  assert.deepEqual(loaded, [41, 42]);
  const [latest] = ledger.current();
  assert.equal(latest.privateKey, "secret-key");
  assert.equal(latest.rpId, "uwaterloo.login.duosecurity.com");
});

test("credential ledger hands out copies so callers cannot rewind it", () => {
  const ledger = credentialLedger([{ credentialId: "duo", signCount: 5 }]);
  ledger.current()[0].signCount = 0;
  ledger.record({ credentialId: "duo", signCount: 6 })[0].signCount = 1;
  assert.equal(ledger.current()[0].signCount, 6);
});
