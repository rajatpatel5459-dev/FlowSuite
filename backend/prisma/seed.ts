import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { prisma } from '../src/lib/prisma.js'
import { seedDefaultPlans } from './seed-plans.js'

export { seedDefaultPlans } from './seed-plans.js'

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await seedDefaultPlans(prisma)
    console.log('Default plans seeded.')
  } finally {
    await prisma.$disconnect()
  }
}
