<script setup lang="ts">
const props = defineProps<{ rows: Array<Record<string, unknown>> }>()
</script>
<template>
  <table class="ui-table">
    <tbody>
      <tr v-for="(row, i) in props.rows" :key="i">
        <td>{{ row }}</td>
      </tr>
    </tbody>
  </table>
</template>
