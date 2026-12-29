const path = require('node:path');
const { Sequelize, DataTypes } = require('sequelize');

const sequelize = new Sequelize({
  dialect: 'sqlite',
  storage: path.join(__dirname, '..', 'database.sqlite'),
  logging: false,
});
const required = (type, extra = {}) => ({ type, allowNull: false, ...extra });
const { STRING, TEXT, INTEGER, BOOLEAN, DATE } = DataTypes;

const User = sequelize.define('user', {
  username: required(STRING, { unique: true }),
  passwordHash: required(STRING),
  isAdmin: required(BOOLEAN, { defaultValue: false }),
  sessionId: STRING,
});
const Category = sequelize.define('category', { name: required(STRING) });
const Event = sequelize.define('event', {
  title: required(STRING),
  description: required(TEXT),
  publishAt: required(DATE),
  deletedAt: DATE,
});
const Photo = sequelize.define('photo', {
  filename: required(STRING),
  mimeType: required(STRING),
  size: required(INTEGER),
});

Category.belongsTo(Category, { as: 'parent', foreignKey: 'parentId' });
Event.belongsTo(Category, { as: 'category', foreignKey: { name: 'categoryId', allowNull: false } });
Event.belongsTo(User, { as: 'createdBy', foreignKey: { name: 'createdById', allowNull: false } });
Event.hasMany(Photo, { as: 'photos', foreignKey: { name: 'eventId', allowNull: false }, onDelete: 'CASCADE' });

module.exports = { sequelize, User, Category, Event, Photo };
