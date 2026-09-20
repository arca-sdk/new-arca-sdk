import { describe, expect, it } from "vitest";
import {
  isSameSerialPort,
  isSameUsbDevice,
  serialPortLabel,
  usbDeviceLabel,
} from "./device-identity.ts";

describe("isSameUsbDevice", () => {
  const printer = { vendorId: 0x04b8, productId: 0x0202, serialNumber: "A1" };

  it("grants nothing until a device was picked", () => {
    expect(isSameUsbDevice(null, printer)).toBe(false);
  });

  it("refuses every other device on the machine", () => {
    expect(isSameUsbDevice(printer, { vendorId: 0x046d, productId: 0x0825 })).toBe(
      false,
    );
  });

  it("tells two units of the same model apart by serial number", () => {
    expect(isSameUsbDevice(printer, { ...printer, serialNumber: "B2" })).toBe(false);
    expect(isSameUsbDevice(printer, { ...printer })).toBe(true);
  });

  it("matches by model when a side has no serial number", () => {
    expect(isSameUsbDevice(printer, { ...printer, serialNumber: "" })).toBe(true);
    expect(
      isSameUsbDevice({ ...printer, serialNumber: undefined }, printer),
    ).toBe(true);
  });
});

describe("usbDeviceLabel", () => {
  it("names the device and always shows its ids", () => {
    expect(
      usbDeviceLabel({
        vendorId: 0x04b8,
        productId: 0x0202,
        manufacturerName: "EPSON",
        productName: "TM-T20II ",
      }),
    ).toBe("EPSON TM-T20II (04b8:0202)");
    expect(usbDeviceLabel({ vendorId: 0x1, productId: 0x2 })).toBe(
      "Dispositivo USB 0001:0002",
    );
  });
});

describe("isSameSerialPort", () => {
  it("follows a USB adapter to another port name", () => {
    const adapter = { portName: "COM3", vendorId: "1a86", productId: "7523" };
    expect(isSameSerialPort(adapter, { ...adapter, portName: "COM5" })).toBe(true);
    expect(isSameSerialPort(adapter, { portName: "COM3" })).toBe(false);
    expect(
      isSameSerialPort(adapter, { portName: "COM3", vendorId: "0403", productId: "6001" }),
    ).toBe(false);
  });

  it("knows a motherboard port by its name only", () => {
    const builtIn = { portName: "ttyS0" };
    expect(isSameSerialPort(builtIn, { portName: "ttyS0" })).toBe(true);
    expect(isSameSerialPort(builtIn, { portName: "ttyS1" })).toBe(false);
    expect(
      isSameSerialPort(builtIn, { portName: "ttyS0", vendorId: "1a86", productId: "7523" }),
    ).toBe(false);
    expect(isSameSerialPort(null, builtIn)).toBe(false);
  });
});

describe("serialPortLabel", () => {
  it("adds the description when there is one", () => {
    expect(serialPortLabel({ portName: "COM3", displayName: "USB-SERIAL CH340" })).toBe(
      "COM3 — USB-SERIAL CH340",
    );
    expect(serialPortLabel({ portName: "ttyS0" })).toBe("ttyS0");
  });
});
