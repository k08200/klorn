import { beforeEach, describe, expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ on: true }));
const fs = vi.hoisted(() => ({ writeFile: vi.fn(), rmdir: vi.fn() }));
const opener = vi.hoisted(() => ({ openFile: vi.fn() }));
const share = vi.hoisted(() => ({ share: vi.fn() }));

vi.mock("./native", () => ({ isNative: () => native.on }));
vi.mock("@capacitor/filesystem", () => ({
  Filesystem: fs,
  Directory: { Cache: "CACHE" },
}));
vi.mock("@capawesome-team/capacitor-file-opener", () => ({ FileOpener: opener }));
vi.mock("@capacitor/share", () => ({ Share: share }));

const {
  cacheSlot,
  clearDeviceFiles,
  deviceFileName,
  openDeviceFile,
  shareDeviceFile,
  sharePrivateFile,
} = await import("./device-file");

const file = () => ({
  blob: new Blob(["%PDF-1.7"], { type: "application/pdf" }),
  name: "계약서 v3.pdf",
  type: "application/pdf",
  key: "att-1",
});

beforeEach(() => {
  vi.clearAllMocks();
  native.on = true;
  fs.writeFile.mockResolvedValue({ uri: "file:///cache/attachments/att-1/계약서 v3.pdf" });
  fs.rmdir.mockResolvedValue(undefined);
  opener.openFile.mockResolvedValue(undefined);
  share.share.mockResolvedValue({});
});

describe("deviceFileName", () => {
  it("drops path parts and characters a file system or header refuses", () => {
    expect(deviceFileName("../../etc/passwd")).toBe("passwd");
    expect(deviceFileName("a\\b\\report.pdf")).toBe("report.pdf");
    expect(deviceFileName('q"1:2?.pdf')).toBe("q_1_2_.pdf");
    expect(deviceFileName("..")).toBe("attachment");
    expect(deviceFileName("  ")).toBe("attachment");
    expect(deviceFileName("계약서 v3.pdf")).toBe("계약서 v3.pdf");
  });
});

describe("cacheSlot", () => {
  it("keeps one safe directory segment per key", () => {
    expect(cacheSlot("att-1")).toBe("att-1");
    expect(cacheSlot("../x/y")).toBe("___x_y");
    expect(cacheSlot("")).toBe("file");
  });
});

describe("on iOS / Android", () => {
  it("writes to the cache, then opens with the app for the type", async () => {
    expect(await openDeviceFile(file())).toBe("opened");
    expect(fs.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({
        path: "attachments/att-1/계약서 v3.pdf",
        directory: "CACHE",
        recursive: true,
        data: btoa("%PDF-1.7"),
      }),
    );
    expect(opener.openFile).toHaveBeenCalledWith({
      path: "file:///cache/attachments/att-1/계약서 v3.pdf",
      mimeType: "application/pdf",
    });
    expect(share.share).not.toHaveBeenCalled();
  });

  it("falls back to the share sheet when no app opens the type", async () => {
    opener.openFile.mockRejectedValue(Object.assign(new Error("No app"), { code: "OPEN_FAILED" }));
    expect(await openDeviceFile(file())).toBe("shared");
    expect(share.share).toHaveBeenCalledWith({
      files: ["file:///cache/attachments/att-1/계약서 v3.pdf"],
      title: "계약서 v3.pdf",
    });
  });

  it("shares from the cache, and a dismissed sheet is not a failure", async () => {
    expect(await shareDeviceFile(file())).toBe("shared");
    share.share.mockRejectedValue(new Error("Share canceled"));
    expect(await shareDeviceFile(file())).toBe("cancelled");
  });

  it("surfaces a write failure", async () => {
    fs.writeFile.mockRejectedValue(new Error("disk full"));
    await expect(openDeviceFile(file())).rejects.toThrow("disk full");
  });
});

describe("a file that must not stay on the phone", () => {
  const slot = { path: "attachments/att-1", directory: "CACHE", recursive: true };

  it("is deleted only after the share sheet has closed", async () => {
    share.share.mockImplementation(async () => {
      expect(fs.rmdir).not.toHaveBeenCalled();
      return {};
    });
    expect(await sharePrivateFile(file())).toBe("shared");
    expect(fs.rmdir).toHaveBeenCalledExactlyOnceWith(slot);
  });

  it("is deleted when the sheet is dismissed, and when sharing or writing fails", async () => {
    share.share.mockRejectedValueOnce(new Error("Share canceled"));
    expect(await sharePrivateFile(file())).toBe("cancelled");
    share.share.mockRejectedValueOnce(new Error("broken"));
    await expect(sharePrivateFile(file())).rejects.toThrow("broken");
    fs.writeFile.mockRejectedValueOnce(new Error("disk full"));
    await expect(sharePrivateFile(file())).rejects.toThrow("disk full");
    expect(fs.rmdir.mock.calls).toEqual([[slot], [slot], [slot]]);
  });

  it("sign-out clears every file; nothing there is fine, and a browser has none", async () => {
    fs.rmdir.mockRejectedValueOnce(new Error("does not exist"));
    await clearDeviceFiles();
    expect(fs.rmdir).toHaveBeenCalledExactlyOnceWith({ ...slot, path: "attachments" });
    native.on = false;
    await clearDeviceFiles();
    expect(fs.rmdir).toHaveBeenCalledOnce();
  });
});

describe("on the web", () => {
  it("uses the browser share sheet with the file, and touches no plugin", async () => {
    native.on = false;
    const shared = vi.fn(async () => {});
    vi.stubGlobal("navigator", { canShare: () => true, share: shared });
    expect(await openDeviceFile(file())).toBe("shared");
    const [arg] = shared.mock.calls[0] as unknown as [{ files: File[]; title: string }];
    expect(arg.title).toBe("계약서 v3.pdf");
    expect(arg.files[0]?.type).toBe("application/pdf");
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(opener.openFile).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
