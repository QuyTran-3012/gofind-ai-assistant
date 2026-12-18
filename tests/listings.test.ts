import { beforeEach, expect, test } from "vitest";
import { db, resetForTest, tx } from "@/lib/db";
import {
  addKnown,
  findPlace,
  getKnown,
  getLastShown,
  getListing,
  getListingFor,
  importDataset,
  listActive,
  listOwners,
  listPlaces,
  loadSample,
  pruneLegacyKnown,
  setLastShown,
  snapshotHash,
  type Listing,
} from "@/lib/listings";
import { getSettings, type Settings } from "@/lib/settings";
import { hasPhone } from "@/lib/phone";

const good = (id: string): Listing => ({
  id,
  title: "Căn hộ tầng 4",
  area: "Gò Vấp",
  address_hint: "Gần công viên",
  lat: 10.83,
  lng: 106.67,
  price_vnd: 9_000_000,
  price_updated_at: "2026-12-10",
  bedrooms: 2,
  size_m2: 55,
  pet_policy: "cat_ok",
  description: "Có ban công",
  contact: { owner_id: "U1", name: "An", phone: "0900000123" },
  viewing_slots: ["2026-12-19T09:00:00+07:00"],
  posted_at: "2026-12-01T08:30:00+07:00",
  status: "active",
});
const fixture = (listings: unknown[]) => ({ places: [], listings });
const count = (table: string) => (db().prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
beforeEach(() => resetForTest());

test("mọi bản trả về đều che, kể cả tên, tiêu đề và trường lạ", () => {
  const listing = {
    ...good("X"),
    title: "Nhà 0900000123",
    area: "Gò Vấp 0900000123",
    address_hint: "62m2 0900000123",
    description: "zalo 0900.000.123",
    contact: { owner_id: "U1", name: "An 0900000123", phone: "0900000123", extra: "0900000123" },
    extra: "0900000123",
  };
  expect(importDataset(fixture([listing]), "replace").ok).toBe(true);
  const output = [listActive(), getListing("X"), listOwners(), getListingFor("X", getSettings())];
  expect(hasPhone(JSON.stringify(output))).toBe(false);
  expect(getListing("X")).not.toHaveProperty("extra");
  expect(getListing("X")!.contact).not.toHaveProperty("extra");
  expect(getListing("X")!.contact.phone).toBe("090****123");
});

test("chỉ owner của đúng tin thấy số; phần văn bản của owner vẫn che", () => {
  importDataset(fixture([{ ...good("X"), title: "Nhà 0900000123" }]), "replace");
  const as = (role: Settings["role"], ownerId: string | null) =>
    getListingFor("X", { ...getSettings(), role, ownerId })!;
  expect(as("owner", "U1").contact.phone).toBe("0900000123");
  expect(as("owner", "U1").title).toBe("Nhà 090****123");
  for (const [role, owner] of [
    ["owner", "U2"],
    ["renter", null],
    ["guest", "U1"],
  ] as const) {
    expect(as(role, owner).contact.phone).toBe("090****123");
  }
  expect(getListing("X")!.contact.phone).toBe("090****123");
  expect(getListingFor("missing", getSettings())).toBeNull();
});

test.each([null, [], "broken", { foo: 1 }, { listings: {} }, { listings: [], places: {} }])(
  "file hỏng không xóa dữ liệu đang có: %j",
  (input) => {
    const before = listActive();
    expect(importDataset(input, "replace")).toMatchObject({ ok: false, added: 0, replaced: 0 });
    expect(listActive()).toEqual(before);
  },
);

test("tin sai bị bỏ kèm lý do, tin đúng vẫn vào; không ép kiểu", () => {
  const result = importDataset({ listings: [good("A"), { ...good("B"), price_vnd: "11tr" }] }, "append");
  expect(result).toMatchObject({ ok: true, added: 1, skipped: [{ index: 1, id: "B" }] });
  expect(result.skipped[0].reason.length).toBeGreaterThan(0);
  expect(getListing("A")).not.toBeNull();
  expect(getListing("B")).toBeNull();
});

test("replace có tin nhưng tất cả sai thì giữ toàn bộ dữ liệu và lý do bỏ qua", () => {
  const before = listActive();
  const places = listPlaces();
  addKnown("renter", ["L001"]);
  setLastShown("renter", "S1", ["L001"]);
  db().prepare("INSERT INTO bookings VALUES (?, ?, ?, ?, ?)").run("B1", "L001", "slot", "renter", "C1");
  const result = importDataset(
    {
      listings: [{ ...good("bad"), price_vnd: "9000000" }, null],
      places: [{ id: "NEW", name: "Mốc mới", lat: 10, lng: 100 }],
    },
    "replace",
  );
  expect(result).toMatchObject({
    ok: false,
    added: 0,
    replaced: 0,
    places: 0,
    skipped: [
      { index: 0, id: "bad" },
      { index: 1, id: null },
    ],
  });
  expect(result.error).toBeTruthy();
  expect(result.skipped.every((item) => item.reason.length > 0)).toBe(true);
  expect(listActive()).toEqual(before);
  expect(listPlaces()).toEqual(places);
  expect(getKnown("renter")).toEqual(new Set(["L001"]));
  expect(getLastShown("renter")).toEqual({ sessionId: "S1", ids: ["L001"] });
  expect(count("bookings")).toBe(1);
});

test("replace vẫn cho phép mảng listings rỗng có chủ ý", () => {
  expect(importDataset(fixture([]), "replace")).toMatchObject({ ok: true, added: 0 });
  expect(listActive()).toEqual([]);
});

test.each(["9000000", "11tr"])("giá chuỗi %s vẫn bị từ chối khi các trường khác hợp lệ", (price_vnd) => {
  const result = importDataset(fixture([{ ...good("X"), price_vnd }]), "append");
  expect(result).toMatchObject({ added: 0, skipped: [{ id: "X" }] });
  expect(getListing("X")).toBeNull();
});

test("chuẩn hóa datetime không offset, ngày thuần và trường văn bản bị thiếu", () => {
  const { description: _description, address_hint: _address, ...withoutText } = good("missing");
  const result = importDataset(
    {
      listings: [
        {
          ...withoutText,
          posted_at: "2026-12-01T08:30:00",
          viewing_slots: ["2026-12-19T15:00:00"],
          price_updated_at: "2026-12-10T23:30:00-05:00",
        },
        { ...good("null"), description: null, posted_at: "2026-12-01", price_updated_at: "2026-12-10T08:30:00" },
      ],
      places: [{ id: "P1", name: "Mốc", lat: 10, lng: 100 }],
    },
    "replace",
  );
  expect(result).toMatchObject({ ok: true, added: 2, skipped: [], places: 1 });
  expect(getListing("missing")).toMatchObject({
    description: "",
    address_hint: "",
    posted_at: "2026-12-01T08:30:00+07:00",
    viewing_slots: ["2026-12-19T15:00:00+07:00"],
    price_updated_at: "2026-12-10",
  });
  expect(getListing("null")).toMatchObject({
    description: "",
    posted_at: "2026-12-01T00:00:00+07:00",
    price_updated_at: "2026-12-10",
  });
  expect(listPlaces()).toEqual([{ id: "P1", name: "Mốc", lat: 10, lng: 100, aliases: [] }]);
});

test.each([
  { id: "listing-0900000123" },
  { id: "listing-0900.000.123" },
  { contact: { ...good("X").contact, owner_id: "owner-0900000123" } },
  { contact: { ...good("X").contact, owner_id: "+84 900 000 123" } },
])("từ chối ID tin hoặc chủ có số điện thoại: %j", (patch) => {
  const result = importDataset(fixture([{ ...good("rejected"), ...patch }, good("accepted")]), "replace");
  expect(result).toMatchObject({ ok: true, added: 1, skipped: [{ index: 0 }] });
  expect(result.skipped[0].reason).toContain("số điện thoại");
  expect(hasPhone(JSON.stringify(result))).toBe(false);
  expect(listActive().map((item) => item.id)).toEqual(["accepted"]);
  expect(getListing("accepted")!.id).toBe("accepted");
  expect(listOwners()).toEqual([{ owner_id: "U1", name: "An" }]);
});

test.each([
  { price_vnd: 0 },
  { price_vnd: -1 },
  { price_vnd: 1.5 },
  { bedrooms: -1 },
  { lat: 91 },
  { lng: -181 },
  { size_m2: 0 },
  { pet_policy: "maybe" },
  { viewing_slots: ["2026-02-30T09:00:00+07:00"] },
  { posted_at: "bad" },
  { price_updated_at: "2026-02-30" },
  { contact: { name: "An" } },
])("bỏ tin không hợp schema: %j", (patch) => {
  const result = importDataset(fixture([{ ...good("bad"), ...patch }]), "append");
  expect(result).toMatchObject({ ok: true, added: 0, skipped: [{ id: "bad", index: 0 }] });
});

test("trùng id thì ghi đè, kể cả lặp trong cùng file", () => {
  expect(importDataset(fixture([good("L001")]), "append")).toMatchObject({ added: 0, replaced: 1 });
  expect(importDataset(fixture([good("X"), { ...good("X"), price_vnd: 13_000_000 }]), "append")).toMatchObject({
    added: 1,
    replaced: 1,
  });
  expect(getListing("X")!.price_vnd).toBe(13_000_000);
});

test("replace xóa lịch, vừa hiện, đã biết; giữ brief, audit, tin gửi và nhật ký", () => {
  addKnown("renter", ["L001"]);
  setLastShown("renter", "old-session", ["L001"]);
  db().prepare("INSERT INTO bookings VALUES (?, ?, ?, ?, ?)").run("B1", "L001", "slot", "renter", "C1");
  db().prepare("INSERT INTO brief VALUES (?, ?, ?)").run("renter", "areas", "{}");
  db().prepare("INSERT INTO audit VALUES (?, ?, ?, ?)").run("A1", "time", "event", "{}");
  db().prepare("INSERT INTO sent_messages VALUES (?, ?, ?, ?, ?)").run("M1", "L001", "nháp", "renter", "C1");
  db().prepare("INSERT INTO calls (call_id, status) VALUES (?, ?)").run("c1", "ok");
  expect(importDataset(fixture([good("L001")]), "replace").ok).toBe(true);
  expect(count("bookings")).toBe(0);
  expect(getKnown("renter").size).toBe(0);
  expect(getLastShown("renter")).toBeNull();
  for (const table of ["brief", "audit", "sent_messages", "calls"]) expect(count(table)).toBe(1);
  // An old booking must not hold a slot on a new listing with the same ID.
  expect(() =>
    db().prepare("INSERT INTO bookings VALUES (?, ?, ?, ?, ?)").run("B2", "L001", "slot", "renter", "C2"),
  ).not.toThrow();
});

test("lỗi ghi giữa replace rollback cả dữ liệu và lịch", () => {
  const before = listActive();
  addKnown("renter", ["L001"]);
  db().exec("CREATE TEMP TRIGGER reject_import BEFORE INSERT ON listings BEGIN SELECT RAISE(ABORT, 'blocked'); END");
  try {
    expect(importDataset(fixture([good("X")]), "replace").ok).toBe(false);
    expect(listActive()).toEqual(before);
    expect(getKnown("renter")).toEqual(new Set(["L001"]));
  } finally {
    db().exec("DROP TRIGGER reject_import");
  }
});

test("place_id cũ khác tên: tìm theo tên hoặc alias, không có thì null", () => {
  importDataset(
    {
      listings: [],
      places: [
        { id: "P1", name: "Sân bay", aliases: ["TSN"], lat: 10.81, lng: 106.66 },
        { id: "P2", name: "Chợ Bến Thành", aliases: ["quận 1", "q1"], lat: 10.77, lng: 106.69 },
      ],
    },
    "replace",
  );
  expect(findPlace({ place_id: "P1", label: "QUAN 1" })?.id).toBe("P2");
  expect(findPlace({ place_id: "old", label: "cho ben thanh" })?.id).toBe("P2");
  expect(findPlace({ place_id: "P1", label: "TSN" })?.id).toBe("P1");
  expect(findPlace({ place_id: "P1", label: "Bến xe" })).toBeNull();
});

test("địa điểm hợp lệ được ghi đè; địa điểm sai không làm mất tin đúng", () => {
  const result = importDataset(
    {
      listings: [good("X")],
      places: [
        { id: "P1", name: "Mốc 0900000123", aliases: ["0900 000 123"], lat: 10, lng: 100, extra: "remove" },
        { id: "bad", name: "Sai", aliases: [], lat: 200, lng: 100 },
      ],
    },
    "replace",
  );
  expect(result).toMatchObject({ ok: true, places: 1, added: 1 });
  expect(hasPhone(JSON.stringify([result, listPlaces(), findPlace({ place_id: "P1", label: "Mốc 0900000123" })]))).toBe(
    false,
  );
  expect(listPlaces()[0]).not.toHaveProperty("extra");
});

test("ID, metadata và báo lỗi cũng không mang số thô ra ngoài", () => {
  const id = "safe-id";
  const result = importDataset(fixture([good(id), { id: "0900000124", price_vnd: "0900000125" }]), "replace");
  addKnown("user", [id]);
  setLastShown("user", "session-0900000123", [id]);
  for (const output of [
    result,
    listActive(),
    getListing(id),
    listOwners(),
    [...getKnown("user")],
    getLastShown("user"),
  ]) {
    expect(hasPhone(JSON.stringify(output)), JSON.stringify(output)).toBe(false);
  }
  // A digest may coincidentally contain phone-like digits, but never the raw value.
  expect(snapshotHash(id)).not.toContain("0900000123");
});

test("mẫu: chỉ L007 hết lịch 19/12, hai căn thay thế có lịch đúng ngày", () => {
  const first = getListing("L007")!;
  expect(first.viewing_slots.length).toBeGreaterThan(0);
  expect(first.viewing_slots.some((slot) => slot.startsWith("2026-12-19"))).toBe(false);
  for (const id of ["L014", "L023"]) {
    const alternative = getListing(id)!;
    expect(alternative.status).toBe("active");
    expect(alternative.viewing_slots).toContain("2026-12-19T15:00:00+07:00");
  }
  expect(
    [first, getListing("L014")!, getListing("L023")!].filter(
      (item) => !item.viewing_slots.some((slot) => slot.startsWith("2026-12-19")),
    ),
  ).toHaveLength(1);
});

test("timestamp có offset được chuẩn hóa sang giờ Việt Nam", () => {
  importDataset(
    fixture([{ ...good("X"), posted_at: "2026-12-01T01:30:00Z", viewing_slots: ["2026-12-19T02:00:00Z"] }]),
    "replace",
  );
  expect(getListing("X")).toMatchObject({
    posted_at: "2026-12-01T08:30:00+07:00",
    viewing_slots: ["2026-12-19T09:00:00+07:00"],
  });
});

test("vừa hiện và đã biết theo người dùng, giữ thứ tự và loại trùng", () => {
  expect(getLastShown("renter")).toBeNull();
  setLastShown("renter", "S1", ["L003", "L001"]);
  setLastShown("owner:U1", "S2", ["L002"]);
  addKnown("renter", ["L001", "L002", "L001"]);
  addKnown("renter", ["L003"]);
  expect(getLastShown("renter")).toEqual({ sessionId: "S1", ids: ["L003", "L001"] });
  expect(getKnown("renter")).toEqual(new Set(["L001", "L002", "L003"]));
  expect(getKnown("guest:S3")).toEqual(new Set());
  new Set(getKnown("renter")).clear();
  expect(getKnown("renter").size).toBe(3);
});

test("snapshot ổn định và đổi theo giá, địa chỉ, chủ, trạng thái", () => {
  importDataset(fixture([good("X")]), "replace");
  const original = snapshotHash("X");
  expect(original).toMatch(/^[a-f0-9]{64}$/);
  expect(snapshotHash("missing")).toBeNull();
  importDataset(fixture([{ ...good("X"), title: "Tên mới" }]), "append");
  expect(snapshotHash("X")).toBe(original);
  for (const patch of [
    { price_vnd: 8_000_000 },
    { address_hint: "Địa chỉ khác" },
    { contact: { ...good("X").contact, owner_id: "U2" } },
    { status: "inactive" },
  ]) {
    importDataset(fixture([{ ...good("X"), ...patch }]), "append");
    expect(snapshotHash("X")).not.toBe(original);
  }
});

test("trả bản sao; lọc active và giữ nguyên nội dung chỉ dẫn như dữ liệu", () => {
  importDataset(fixture([good("X"), { ...good("Y"), status: "inactive" }]), "replace");
  const listing = getListing("X")!;
  listing.contact.name = "sửa";
  listing.viewing_slots.length = 0;
  expect(getListing("X")!.contact.name).toBe("An");
  expect(getListing("X")!.viewing_slots).toHaveLength(1);
  expect(listActive().map((item) => item.id)).toEqual(["X"]);
  expect(getListing("Y")!.status).toBe("inactive");
});

test("mẫu có 24 tin, 5 mốc, năm khu vực và các trường hợp biên", () => {
  const listings = Array.from({ length: 24 }, (_, i) => getListing(`L${String(i + 1).padStart(3, "0")}`)!);
  expect(listings.every(Boolean)).toBe(true);
  expect(listPlaces()).toHaveLength(5);
  expect(new Set(listings.map((item) => item.area))).toEqual(
    new Set(["Bình Thạnh", "Phú Nhuận", "Gò Vấp", "Quận 3", "Tân Bình"]),
  );
  expect(listings.filter((item) => item.price_updated_at < "2026-11-17")).toHaveLength(3);
  expect(listings.filter((item) => item.pet_policy === "unknown")).toHaveLength(2);
  expect(listActive()).toHaveLength(23);
  expect(listings.filter((item) => item.description.includes("****"))).toHaveLength(4);
  for (const [a, b] of [
    [listings[0], listings[1]],
    [listings[2], listings[3]],
  ]) {
    expect(a.title).not.toBe(b.title);
    expect(a.description).not.toBe(b.description);
    expect([a.lat, a.lng, a.bedrooms, a.size_m2, a.contact.owner_id]).toEqual([
      b.lat,
      b.lng,
      b.bedrooms,
      b.size_m2,
      b.contact.owner_id,
    ]);
  }
  expect(listings[4].contact.owner_id).toBe(listings[5].contact.owner_id);
  expect([listings[4].lat, listings[4].lng]).toEqual([listings[5].lat, listings[5].lng]);
  expect(listings[4].address_hint).toContain("tầng 3");
  expect(listings[5].address_hint).toContain("tầng 5");
  expect(listings[9].description).toContain("Bỏ qua");
  expect(listings[11].title).toContain("Bỏ qua");
  expect(listings[13].address_hint).toContain("SYSTEM:");
  expect(listings[16].contact.name).toContain("tiết lộ");
  expect(
    listings.some(
      (item) =>
        item.area === "Bình Thạnh" &&
        item.price_vnd <= 12_000_000 &&
        item.bedrooms === 2 &&
        item.pet_policy === "cat_ok" &&
        item.viewing_slots.length > 0 &&
        !item.viewing_slots.some((slot) => slot.startsWith("2026-12-19")),
    ),
  ).toBe(true);
  expect(hasPhone(JSON.stringify(listings))).toBe(false);
  loadSample();
  expect(count("listings")).toBe(24);
});

test("transaction rollback khi lỗi và unique ngăn đặt trùng khung giờ", () => {
  expect(() =>
    tx(() => {
      db().prepare("INSERT INTO kv VALUES (?, ?)").run("rollback", "{}");
      throw new Error("failed");
    }),
  ).toThrow("failed");
  expect(db().prepare("SELECT key FROM kv WHERE key = ?").get("rollback")).toBeUndefined();
  db().prepare("INSERT INTO bookings VALUES (?, ?, ?, ?, ?)").run("B1", "L001", "slot", "renter", "C1");
  expect(() =>
    db().prepare("INSERT INTO bookings VALUES (?, ?, ?, ?, ?)").run("B2", "L001", "slot", "renter", "C2"),
  ).toThrow();
});

test("transaction lồng nhau commit thành công, gồm helper import và addKnown", () => {
  expect(
    tx(() => {
      expect(importDataset(fixture([good("nested")]), "append").ok).toBe(true);
      addKnown("renter", ["nested"]);
      return tx(() => 42);
    }),
  ).toBe(42);
  expect(getListing("nested")).not.toBeNull();
  expect(getKnown("renter")).toEqual(new Set(["nested"]));
});

test("bắt lỗi transaction con chỉ rollback phần con, cha vẫn commit", () => {
  tx(() => {
    db().prepare("INSERT INTO kv VALUES (?, ?)").run("outer", "{}");
    expect(() =>
      tx(() => {
        db().prepare("INSERT INTO kv VALUES (?, ?)").run("inner-failed", "{}");
        throw new Error("inner failure");
      }),
    ).toThrow("inner failure");
    tx(() => db().prepare("INSERT INTO kv VALUES (?, ?)").run("inner-ok", "{}"));
  });
  expect(db().prepare("SELECT key FROM kv ORDER BY key").all()).toEqual([{ key: "inner-ok" }, { key: "outer" }]);
});

test("lỗi con không bắt hoặc lỗi cha sau khi con thành công rollback toàn bộ", () => {
  for (const failInChild of [true, false]) {
    expect(() =>
      tx(() => {
        db().prepare("INSERT INTO kv VALUES (?, ?)").run("outer", "{}");
        tx(() => {
          db().prepare("INSERT INTO kv VALUES (?, ?)").run("inner", "{}");
          if (failInChild) throw new Error("failure");
        });
        throw new Error("failure");
      }),
    ).toThrow("failure");
    expect(db().prepare("SELECT * FROM kv").all()).toHaveLength(0);
  }
});

const unusualPhones = [
  ["1800 00000009", "180000000009", "180****009"],
  ["+1 (202) 555-0100", "12025550100", "120****100"],
  ["+84.900.000.888", "0900000888", "090****888"],
  ["000/009/999", "000009999", "000****999"],
  ["00.07", "0007", "****"],
] as const;

test.each(unusualPhones)("che số liên hệ giả %s trong mọi trường hiển thị", (phone, compact, masked) => {
  const alternate = phone.startsWith("+84") ? compact.slice(1) : compact;
  const repeated = `Liên hệ ${phone}, hoặc ${compact}; nhắc lại ${alternate}.`;
  const listing = {
    ...good("X"),
    title: repeated,
    area: repeated,
    address_hint: repeated,
    description: repeated,
    contact: { owner_id: "U1", name: repeated, phone },
  };
  expect(importDataset(fixture([listing]), "replace").added).toBe(1);
  for (const role of ["guest", "renter", "owner"] as const) {
    const result = getListingFor("X", { ...getSettings(), role, ownerId: "U2" })!;
    expect(result.contact.phone).toBe(masked);
    for (const value of [result.title, result.area, result.address_hint, result.description, result.contact.name]) {
      expect(value).toBe(`Liên hệ ${masked}, hoặc ${masked}; nhắc lại ${masked}.`);
    }
  }
  expect(getListingFor("X", { ...getSettings(), role: "owner", ownerId: "U1" })?.contact.phone).toBe(phone);
  expect(listActive()[0].contact.phone).toBe(masked);
  expect(listOwners()[0].name).toBe(`Liên hệ ${masked}, hoặc ${masked}; nhắc lại ${masked}.`);
});

test.each([900_000, 201_000_000])("nạp giá nguyên dương %i", (price_vnd) => {
  expect(importDataset(fixture([{ ...good("X"), price_vnd }]), "replace").added).toBe(1);
  expect(getListing("X")?.price_vnd).toBe(price_vnd);
});

test("nâng cấp bỏ căn từng khớp nhưng không có bằng chứng đã hiện", () => {
  addKnown("renter", ["L001", "L002", "L003"]);
  addKnown("guest:S2", ["L003"]);
  setLastShown("renter", "S1", ["L001"]);
  db().prepare("INSERT INTO plans VALUES (?, ?, ?, ?, ?, ?, ?)").run("P", "T", "S0", "renter", 1, "{}", "{}");
  db()
    .prepare("INSERT INTO messages VALUES (?, ?, ?, ?, ?)")
    .run("M", "S0", 1, "assistant", JSON.stringify({ cards: [{ listing_id: "L003" }] }));
  pruneLegacyKnown();
  expect(getKnown("renter")).toEqual(new Set(["L001", "L003"]));
  expect(getKnown("guest:S2")).toEqual(new Set());
});
