export async function findVerifiedDealers(prisma: any) {
  return prisma.dealer.findMany({ where: { verified: true } })
}
