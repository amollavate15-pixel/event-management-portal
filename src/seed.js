const bcrypt = require('bcryptjs');
const { sequelize, User, Category } = require('./db');

async function main() {
  await sequelize.sync();
  const users = [['admin', 'Admin@123', true], ['usera', 'User@123', false]];
  for (const [username, password, isAdmin] of users) {
    const passwordHash = await bcrypt.hash(password, 10);
    await User.findOrCreate({ where: { username }, defaults: { passwordHash, isAdmin } });
  }
  if (!(await Category.count())) await Category.create({ name: 'General' });
}
main().finally(() => sequelize.close());
