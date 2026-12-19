<script setup lang="ts">
import { onMounted } from 'vue'
import ConnectionBar from './components/ConnectionBar.vue'
import FrameTable from './components/FrameTable.vue'
import SendPanel from './components/SendPanel.vue'
import { useCanStore } from './stores/can'

const store = useCanStore()

onMounted(async () => {
  console.info('[renderer] App mounted, window.canAPI =', typeof window.canAPI)
  await store.init()
  // 仅开发模式：自动连接虚拟设备，开箱即可看到实时报文流
  if (import.meta.env.DEV) {
    try {
      await store.connect()
      console.info('[renderer] dev auto-connected to virtual driver')
    } catch (err) {
      console.error('[renderer] dev auto-connect failed:', err)
    }
  }
})
</script>

<template>
  <div class="app-shell">
    <ConnectionBar />
    <main class="workspace">
      <FrameTable class="monitor-pane" />
      <SendPanel class="send-pane" />
    </main>
  </div>
</template>
