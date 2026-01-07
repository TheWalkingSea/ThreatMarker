function MyObject(val) {
  this.val = val;
  return 100;
}
const instance = new MyObject(42);
instance.val;