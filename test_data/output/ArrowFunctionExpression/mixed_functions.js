var obj = {
  value: 50,
  getValue: function () {
    return this.value;
  },
  arrowGetValue: () => {
    return this;
  }
};

var result1 = (obj.getValue(), 50);
50;
result2;

var regularFunc = function () {
  var inner = () => {
    return this;
  };
  return inner();
};

var unboundFunc = regularFunc;
var result2 = unboundFunc();
result2;
