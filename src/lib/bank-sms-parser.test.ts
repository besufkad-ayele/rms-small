import { describe, expect, it } from "vitest";
import { labelForBankProvider, parseBankSms } from "@/lib/bank-sms-parser";

describe("parseBankSms", () => {
  it("parses a standard CBE credit alert with receipt URL", () => {
    const msg =
      "Dear Customer, Your Account 1000*****1234 has been Credited with ETB 4,500.00 from ABEBE KEBEDE on 31/12/2026. Ref No FT26365ABC12. Your Current Balance is ETB 52,300.50. https://apps.cbe.com.et:100/?id=FT26365ABC12";
    const res = parseBankSms("CBE", msg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data).toEqual({
      provider: "cbe",
      transactionId: "FT26365ABC12",
      amount: 4500,
      currency: "ETB",
      senderName: "ABEBE KEBEDE",
      accountHint: "1000*****1234",
      balance: 52300.5,
      receiptUrl: "https://apps.cbe.com.et:100/?id=FT26365ABC12",
    });
  });

  it("parses a Telebirr incoming payment SMS with receipt link", () => {
    const msg =
      "You have received ETB 1,250.75 from Tigist Alemu (251911223344) on 31/12/2026 10:15:00. Your transaction number is DB89XY1234. Your current balance is ETB 8,900.25. https://transactioninfo.ethiotelecom.et/receipt/DB89XY1234";
    const res = parseBankSms("telebirr", msg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.provider).toBe("telebirr");
    expect(res.data.transactionId).toBe("DB89XY1234");
    expect(res.data.amount).toBe(1250.75);
    expect(res.data.senderName).toBe("Tigist Alemu");
    expect(res.data.balance).toBe(8900.25);
    expect(res.data.receiptUrl).toBe(
      "https://transactioninfo.ethiotelecom.et/receipt/DB89XY1234",
    );
  });

  it("parses Awash Bank credit alerts", () => {
    const msg =
      "Your account 01320****998 has been credited with ETB 950.00. Ref: AWB99887766. Current balance is ETB 12,400.00.";
    const res = parseBankSms("AwashBank", msg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.provider).toBe("awash");
    expect(res.data.transactionId).toBe("AWB99887766");
    expect(res.data.amount).toBe(950);
  });

  it("parses Dashen Bank credit alerts", () => {
    const msg =
      "Dear customer, ETB 2,100.50 has been credited to your account 5012****111 from Dawit T. Txn ID: DSH77665544.";
    const res = parseBankSms("DashenBank", msg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.provider).toBe("dashen");
    expect(res.data.transactionId).toBe("DSH77665544");
    expect(res.data.amount).toBe(2100.5);
    expect(res.data.senderName).toBe("Dawit T");
  });

  it("parses Bank of Abyssinia alerts", () => {
    const msg =
      "Account 1234***89 credited with ETB 680.00. Reference No BOA55443322. Available balance ETB 4,000.00.";
    const res = parseBankSms("BOA", msg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.provider).toBe("boa");
    expect(res.data.transactionId).toBe("BOA55443322");
    expect(res.data.amount).toBe(680);
  });

  it("parses CBE Birr incoming alerts", () => {
    const msg =
      "You have received ETB 320.00 from Sara M on 31/12/2026. Transaction ID: CB99887711.";
    const res = parseBankSms("CBEBirr", msg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.data.provider).toBe("cbe-birr");
    expect(res.data.transactionId).toBe("CB99887711");
    expect(res.data.amount).toBe(320);
  });

  it("rejects debit / withdrawal SMS", () => {
    const msg =
      "Dear Customer, Your Account 1000*****1234 has been Debited with ETB 500.00. Ref No FT26365ZZZ99.";
    const res = parseBankSms("CBE", msg);
    expect(res.ok).toBe(false);
  });

  it("rejects OTP verification messages", () => {
    const msg = "Your Telebirr verification code (OTP) is 482910. Do not share.";
    const res = parseBankSms("telebirr", msg);
    expect(res.ok).toBe(false);
  });

  it("rejects messages missing a transaction reference ID", () => {
    const msg = "You have received ETB 500.00 from someone.";
    const res = parseBankSms("CBE", msg);
    expect(res.ok).toBe(false);
  });

  it("rejects empty messages", () => {
    expect(parseBankSms("CBE", "   ").ok).toBe(false);
  });

  it("formats provider labels cleanly", () => {
    expect(labelForBankProvider("cbe")).toBe("CBE");
    expect(labelForBankProvider("telebirr")).toBe("Telebirr");
    expect(labelForBankProvider("cbe-birr")).toBe("CBE Birr");
    expect(labelForBankProvider("awash")).toBe("Awash Bank");
  });
});
