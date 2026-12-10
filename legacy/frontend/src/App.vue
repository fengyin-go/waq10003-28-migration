<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">测绘数据台</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">工程测绘队管理控制网与观测数据，沿导线核对待检与复测结果。</span>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
const navItems = [{ label: "运营概览", path: "/" }, { label: "控制点", path: "/cpoint" }, { label: "水准路线", path: "/leveling" }, { label: "导线测站", path: "/traverse_st" }, { label: "GNSS基线", path: "/gnss" }, { label: "全站仪读数", path: "/tsreading" }, { label: "水准标石", path: "/benchmark" }, { label: "测量标志", path: "/monument" }, { label: "平差计算", path: "/adjustment" }, { label: "坐标转换", path: "/transform" }, { label: "误差预算", path: "/errorbudget" }, { label: "仪器校准", path: "/calibration" }, { label: "观测组", path: "/observset" }, { label: "网平差", path: "/networkadj" }, { label: "基准定义", path: "/datum" }, { label: "投影参数", path: "/projection" }, { label: "外业草图", path: "/sketchbook" }, { label: "质量检查", path: "/qacheck" }, { label: "数据交付", path: "/datapack" }]
</script>
