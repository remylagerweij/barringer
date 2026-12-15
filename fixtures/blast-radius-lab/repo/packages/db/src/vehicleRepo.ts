export async function findActiveVehicles(prisma: any) {
  return prisma.vehicle.findMany({ where: { status: "ACTIVE" } })
}
