export async function loadDynamicWidget(name: string) {
  return import("./widgets/" + name)
}
