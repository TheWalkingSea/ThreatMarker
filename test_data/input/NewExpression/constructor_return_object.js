function MyObject(val) {
  this.val = val;
  return { val: 100 };
}
var instance = new MyObject(42);
instance.val;
