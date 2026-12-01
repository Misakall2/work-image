import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import sharp from "sharp";
import {
  decryptCredentials,
  encryptCredentials,
  parseCredentialMasterKeys,
} from "../crypto/credentials.js";
import {
  InMemoryMediaObjectStore,
  type MediaObjectStore,
  S3MediaObjectStore,
} from "../media/object-storage.js";
import {
  ImageRelayError,
  MockImageRelayAdapter,
  OpenAICompatImageRelayAdapter,
} from "./adapter.js";

async function main(): Promise<void> {
  const validPng = await sharp({
    create: { width: 128, height: 96, channels: 3, background: { r: 220, g: 190, b: 160 } },
  })
    .png()
    .toBuffer();

  const validWebp = await sharp({
    create: { width: 128, height: 96, channels: 3, background: { r: 160, g: 210, b: 190 } },
  })
    .webp()
    .toBuffer();

  let sawEditMultipartFile = false;
  let lastAuthHeader = "";

  const mockRelayServer = createServer(async (req, res) => {
    lastAuthHeader = req.headers.authorization ?? "";
    const url = req.url ?? "/";

    if (req.method === "GET" && url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "gpt-image-1" }, { id: "dall-e-3" }] }));
      return;
    }

    if (req.method === "GET" && url === "/temp/edited.webp") {
      res.writeHead(200, { "content-type": "image/webp" });
      res.end(validWebp);
      return;
    }

    if (req.method === "POST" && url === "/v1/images/generations") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString("utf8")) as { prompt?: string };

      if (payload.prompt?.includes("__BAD_SVG__")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "job_bad_svg",
            data: [{ b64_json: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64") }],
          }),
        );
        return;
      }

      if (payload.prompt?.includes("__SSRF_URL__")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "job_ssrf",
            data: [{ url: "http://169.254.169.254/latest/meta-data/iam" }],
          }),
        );
        return;
      }

      if (payload.prompt?.includes("__TIMEOUT__")) {
        await new Promise((resolve) => setTimeout(resolve, 600));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [] }));
        return;
      }

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "job_gen_001",
          data: [{ b64_json: validPng.toString("base64"), revised_prompt: "ok-gen" }],
        }),
      );
      return;
    }

    if (req.method === "POST" && url === "/v1/images/edits") {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const rawBody = Buffer.concat(chunks);
      const ct = req.headers["content-type"] ?? "";
      sawEditMultipartFile =
        ct.includes("multipart/form-data") &&
        rawBody.includes(Buffer.from('name="image"')) &&
        rawBody.includes(validPng.subarray(0, 16));

      const addr = mockRelayServer.address() as AddressInfo;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "job_edit_002",
          data: [{ url: `http://127.0.0.1:${addr.port}/temp/edited.webp` }],
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve) => mockRelayServer.listen(0, "127.0.0.1", resolve));
  const addr = mockRelayServer.address() as AddressInfo;
  const mockBaseUrl = `http://127.0.0.1:${addr.port}`;

  // Use real S3/MinIO when S3_ENDPOINT is set (local live Docker MinIO test), else InMemory store
  const useLiveS3 = Boolean(process.env.S3_ENDPOINT);
  let s3Store: S3MediaObjectStore | null = null;
  const storage: MediaObjectStore = useLiveS3
    ? (s3Store = new S3MediaObjectStore({
        endpoint: process.env.S3_ENDPOINT!,
        region: process.env.S3_REGION ?? "us-east-1",
        bucket: process.env.S3_BUCKET ?? "work-image-dev",
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? "CHANGE_ME_S3_ACCESS_KEY",
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? "CHANGE_ME_S3_SECRET_KEY",
        forcePathStyle: true,
      }))
    : new InMemoryMediaObjectStore();

  try {
    // 1. Encrypt & decrypt relay API key with AES-256-GCM + AAD, then discover /v1/models
    const masterKey = randomBytes(32).toString("base64");
    const ring = parseCredentialMasterKeys(`1:${masterKey}`, 1);
    const aadCtx = {
      ownerUserId: "11111111-1111-4111-8111-111111111111",
      connectionId: "22222222-2222-4222-8222-222222222222",
    };
    const encrypted = encryptCredentials({ apiKey: "demo-relay-key-001" }, aadCtx, ring);
    const decrypted = decryptCredentials(
      encrypted.encryptedCredentials,
      encrypted.keyVersion,
      aadCtx,
      ring,
    );

    const adapter = new OpenAICompatImageRelayAdapter(
      {
        baseUrl: mockBaseUrl,
        apiKey: String(decrypted.apiKey),
        defaultTimeoutMs: 5000,
        downloadOptions: { allowUnsafeLocalHttpForTests: true },
      },
      storage,
    );

    const models = await adapter.listModels();
    assert.deepEqual(models, ["gpt-image-1", "dall-e-3"]);
    assert.equal(lastAuthHeader, "Bearer demo-relay-key-001");
    console.log(
      `PASS [1/6]: AES-256-GCM decrypted key authenticated /v1/models (${useLiveS3 ? "live S3/MinIO" : "memory store"}).`,
    );

    // 2. Generate image (b64_json) -> validated & stored in object storage
    const execCtx = {
      ownerUserId: aadCtx.ownerUserId,
      taskId: "33333333-3333-4333-8333-333333333333",
      assetKind: "before",
    };
    const genRes = await adapter.generateImage(
      { prompt: "卫生间改造前自然光实拍", model: "gpt-image-1", size: "1024x1024" },
      execCtx,
    );
    assert.equal(genRes.relayJobId, "job_gen_001");
    assert.equal(genRes.asset.mimeType, "image/png");
    assert.equal(genRes.asset.width, 128);
    assert.equal(genRes.asset.height, 96);
    assert.ok(genRes.asset.storageKey.startsWith(`tasks/${execCtx.ownerUserId}/${execCtx.taskId}/before/`));
    console.log("PASS [2/6]: /v1/images/generations (b64_json) validated via Sharp and persisted cleanly.");

    // 3. Edit image -> loads binary from private storage (multipart) & validates temporary URL response
    const editRes = await adapter.editImage(
      {
        prompt: "同机位替换为灰色柔光砖",
        model: "gpt-image-1",
        refStorageKey: genRes.asset.storageKey,
      },
      { ...execCtx, assetKind: "after" },
    );
    assert.equal(sawEditMultipartFile, true);
    assert.equal(editRes.relayJobId, "job_edit_002");
    assert.equal(editRes.asset.mimeType, "image/webp");
    assert.equal(editRes.asset.width, 128);
    assert.equal(editRes.asset.height, 96);
    console.log(
      "PASS [3/6]: /v1/images/edits streamed reference binary from private storage and validated URL output.",
    );

    // 4. Malicious SVG payload rejected with INVALID_RELAY_IMAGE and NEVER stored
    await assert.rejects(
      () => adapter.generateImage({ prompt: "__BAD_SVG__", model: "gpt-image-1" }, execCtx),
      (err: unknown) => err instanceof ImageRelayError && err.code === "INVALID_RELAY_IMAGE",
    );
    console.log("PASS [4/6]: Malicious SVG relay response rejected with INVALID_RELAY_IMAGE.");

    // 5. SSRF metadata URL rejected with SSRF_BLOCKED
    const strictAdapter = new OpenAICompatImageRelayAdapter(
      {
        baseUrl: mockBaseUrl,
        apiKey: "demo-relay-key-001",
        defaultTimeoutMs: 5000,
        downloadOptions: { allowUnsafeLocalHttpForTests: false },
      },
      storage,
    );
    await assert.rejects(
      () => strictAdapter.generateImage({ prompt: "__SSRF_URL__", model: "gpt-image-1" }, execCtx),
      (err: unknown) => err instanceof ImageRelayError && err.code === "SSRF_BLOCKED",
    );
    console.log("PASS [5/6]: Relay returning cloud metadata URL blocked with SSRF_BLOCKED.");

    // 6. Timeout classified as RELAY_TIMEOUT_UNCERTAIN + MockImageRelayAdapter verified
    const fastTimeoutAdapter = new OpenAICompatImageRelayAdapter(
      {
        baseUrl: mockBaseUrl,
        apiKey: "demo-relay-key-001",
        defaultTimeoutMs: 150,
      },
      storage,
    );
    await assert.rejects(
      () =>
        fastTimeoutAdapter.generateImage({ prompt: "__TIMEOUT__", model: "gpt-image-1" }, execCtx),
      (err: unknown) => err instanceof ImageRelayError && err.code === "RELAY_TIMEOUT_UNCERTAIN",
    );

    const mockAdapter = new MockImageRelayAdapter(storage, "ok");
    const mockGen = await mockAdapter.generateImage({ prompt: "mock", model: "mock-image-v1" }, execCtx);
    assert.equal(mockGen.asset.mimeType, "image/png");
    mockAdapter.setMode("timeout");
    await assert.rejects(
      () => mockAdapter.generateImage({ prompt: "mock", model: "mock-image-v1" }, execCtx),
      (err: unknown) => err instanceof ImageRelayError && err.code === "RELAY_TIMEOUT_UNCERTAIN",
    );
    console.log("PASS [6/6]: Timeout classified as RELAY_TIMEOUT_UNCERTAIN & MockImageRelayAdapter verified.");
    console.log("ALL 6 IMAGE RELAY, CRYPTO & MEDIA SECURITY INTEGRATION CHECKS PASSED.");
  } finally {
    s3Store?.destroy();
    await new Promise<void>((resolve) => mockRelayServer.close(() => resolve()));
  }
}

void main().catch((error) => {
  console.error("Image relay integration test failed:", error);
  process.exitCode = 1;
});
