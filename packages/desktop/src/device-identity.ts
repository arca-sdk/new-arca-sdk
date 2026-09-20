/** The part of Electron's `USBDevice` that identifies a physical device. */
export interface UsbIdentity {
  vendorId: number;
  productId: number;
  serialNumber?: string;
}

/** The device the operator picked as the printer, as kept on disk. */
export interface RememberedUsbDevice extends UsbIdentity {
  /** What the chooser showed, for the prompt that forgets it. */
  label: string;
}

/**
 * Whether `device` is the remembered one. Cheap printers often report no
 * serial number (or the same one for every unit), so the serial only tells
 * two devices apart when both sides have it.
 */
export function isSameUsbDevice(
  remembered: UsbIdentity | null,
  device: UsbIdentity,
): boolean {
  if (!remembered) return false;
  if (
    remembered.vendorId !== device.vendorId ||
    remembered.productId !== device.productId
  ) {
    return false;
  }
  if (!remembered.serialNumber || !device.serialNumber) return true;
  return remembered.serialNumber === device.serialNumber;
}

function hex(id: number): string {
  return id.toString(16).padStart(4, "0");
}

/** The name of a device in the chooser: what it says it is, plus its USB ids. */
export function usbDeviceLabel(
  device: UsbIdentity & { productName?: string; manufacturerName?: string },
): string {
  const ids = `${hex(device.vendorId)}:${hex(device.productId)}`;
  const name = [device.manufacturerName, device.productName]
    .map((part) => part?.trim())
    .filter(Boolean)
    .join(" ");
  return name ? `${name} (${ids})` : `Dispositivo USB ${ids}`;
}

/** The part of Electron's `SerialPort` that identifies a port. */
export interface SerialIdentity {
  /** `COM3`, `ttyUSB0`: all a motherboard port has to go by. */
  portName: string;
  /** Present on USB adapters, which is what most registers use. */
  vendorId?: string;
  productId?: string;
  serialNumber?: string;
}

export interface RememberedSerialPort extends SerialIdentity {
  label: string;
}

/**
 * Whether `port` is the remembered one. A USB adapter is recognised by its
 * ids, because its port name moves (COM3 today, COM5 in another socket); a
 * port without ids can only be recognised by its name.
 */
export function isSameSerialPort(
  remembered: SerialIdentity | null,
  port: SerialIdentity,
): boolean {
  if (!remembered) return false;
  if (remembered.vendorId && remembered.productId) {
    if (
      remembered.vendorId !== port.vendorId ||
      remembered.productId !== port.productId
    ) {
      return false;
    }
    if (!remembered.serialNumber || !port.serialNumber) return true;
    return remembered.serialNumber === port.serialNumber;
  }
  return !port.vendorId && remembered.portName === port.portName;
}

/** The name of a port in the chooser. */
export function serialPortLabel(
  port: SerialIdentity & { displayName?: string },
): string {
  const name = port.displayName?.trim();
  return name && name !== port.portName ? `${port.portName} — ${name}` : port.portName;
}
