var obj = {
  val: 42,
  getVal: function() {
    return this.val + ' is the value';
  }
};

var unbindedfunc = obj.getVal;

unbindedfunc();