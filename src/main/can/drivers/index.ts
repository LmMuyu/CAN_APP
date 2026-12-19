import type { DriverDescriptor } from '../../../shared/can'
import type { CanDriver } from './types'
import { VirtualDriver } from './VirtualDriver'
import { SlcanDriver } from './SlcanDriver'

/** 驱动工厂：UI 选择的 driverId 在这里映射到具体实现 */
export function createDriver(driverId: string): CanDriver {
  switch (driverId) {
    case 'virtual':
      return new VirtualDriver()
    case 'slcan':
      return new SlcanDriver()
    default:
      throw new Error(`未知的 CAN 驱动：${driverId}`)
  }
}

/** 渲染层连接栏展示的驱动清单 */
export const DRIVER_DESCRIPTORS: DriverDescriptor[] = [
  {
    id: 'virtual',
    label: '虚拟设备（无硬件演示）',
    kind: 'virtual',
    needsSerialPort: false,
    supportsFd: false,
    note: '软件模拟报文，用于验证界面、批量刷新与 CSV 记录链路'
  },
  {
    id: 'slcan',
    label: '串口 CAN · slcan/LAWICEL（CANable / USB2CAN）',
    kind: 'slcan',
    needsSerialPort: true,
    supportsFd: false,
    note: '适用于刷了 slcan 固件的 CANable、部分 USB2CAN 串口设备；标准 slcan 不支持 CAN FD'
  }
]
