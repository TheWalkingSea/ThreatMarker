var obj = {
  val: 42,
  fname: "Austin",
  name: this.fname,
  getVal: function() {
    return this.val;
  }
};

(obj.getVal(), 42);
