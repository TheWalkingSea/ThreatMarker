var obj = {
  val: 42,
  getVal: function() {
    return this.val;
  }
};

(obj.getVal(), 42);
