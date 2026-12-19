import type { CanFrame, CanFrameInput, ConnectOptions } from '../../../shared/can'

/**
 * 所有 CAN 硬件适配器的统一接口。
 * 界面、总线、记录器只依赖该接口；接入新品牌（周立功 ControlCAN、PCAN、
 * CANFD 串口私有协议等）时新增一个实现并在 drivers/index.ts 注册即可。
 */
export interface CanDriver {
  readonly id: string
  open(options: ConnectOptions): Promise<void>
  close(): Promise<void>
  /** 发送一帧；实现只负责把帧交给硬件，TX 记录与广播由 CanBus 负责 */
  send(frame: CanFrameInput): Promise<void>
  /** 注册接收回调：硬件收到的帧（仅 RX）通过它进入总线 */
  onFrame(handler: (frame: CanFrame) => void): void
}
