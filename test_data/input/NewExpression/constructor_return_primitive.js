function MyObject(val) {
  this.val = val;
  return 100;
}
var instance = new MyObject(42);
instance.val;